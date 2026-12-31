package git

import (
	"fmt"
	"strings"
	"sync"
	"testing"
)

func TestIsCanonicalCommitSHA(t *testing.T) {
	valid40 := strings.Repeat("a1b2c3d4", 5)
	valid64 := strings.Repeat("0123456789abcdef", 4)
	if !IsCanonicalCommitSHA(valid40) {
		t.Fatalf("expected 40-hex SHA to be valid")
	}
	if !IsCanonicalCommitSHA(valid64) {
		t.Fatalf("expected 64-hex SHA to be valid")
	}
	for _, bad := range []string{"", "HEAD", "main", "abc1234", strings.ToUpper(valid40), valid40[:39] + "z"} {
		if IsCanonicalCommitSHA(bad) {
			t.Fatalf("expected %q to be rejected as non-canonical SHA", bad)
		}
	}
}

func TestDiffCache_ByteBudgetEvictionAndReplacement(t *testing.T) {
	cache := NewDiffCache(2000, 1200)
	repo := "/repo/a"
	gen := cache.Generation(repo)

	makeDiff := func(name string, payloadLen int) DiffResult {
		return DiffResult{
			Path: name,
			Hunks: []DiffHunk{{
				Lines: []DiffLine{{Type: "add", Content: strings.Repeat("x", payloadLen)}},
			}},
		}
	}

	k1 := CommitDiffCacheKey(repo, strings.Repeat("1", 40), "a.go", "", false, false)
	k2 := CommitDiffCacheKey(repo, strings.Repeat("2", 40), "b.go", "", false, false)
	k3 := CommitDiffCacheKey(repo, strings.Repeat("3", 40), "c.go", "", false, false)

	if !cache.SetIfGeneration(repo, gen, k1, makeDiff("a.go", 400)) {
		t.Fatalf("expected k1 to be cached")
	}
	if !cache.SetIfGeneration(repo, gen, k2, makeDiff("b.go", 400)) {
		t.Fatalf("expected k2 to be cached")
	}

	// Touch k1 so k2 becomes least-recently-used.
	if _, ok := cache.Get(k1); !ok {
		t.Fatalf("expected k1 hit")
	}

	// Insert k3; should evict k2 to stay within 2000 bytes.
	if !cache.SetIfGeneration(repo, gen, k3, makeDiff("c.go", 400)) {
		t.Fatalf("expected k3 to be cached")
	}
	if _, ok := cache.Get(k2); ok {
		t.Fatalf("expected LRU k2 to be evicted")
	}
	if _, ok := cache.Get(k1); !ok {
		t.Fatalf("expected MRU k1 to remain")
	}

	// Oversized entry should be rejected without evicting existing entries.
	kBig := CommitDiffCacheKey(repo, strings.Repeat("4", 40), "big.go", "", false, true)
	if cache.SetIfGeneration(repo, gen, kBig, makeDiff("big.go", 2000)) {
		t.Fatalf("expected oversized entry to be rejected")
	}
	if _, ok := cache.Get(k1); !ok {
		t.Fatalf("expected k1 to remain after oversized rejection")
	}

	// Replacement updates tracked byte accounting accurately.
	_, beforeBytes := cache.Stats()
	if !cache.SetIfGeneration(repo, gen, k1, makeDiff("a.go", 100)) {
		t.Fatalf("expected k1 replacement to succeed")
	}
	_, afterBytes := cache.Stats()
	if afterBytes >= beforeBytes {
		t.Fatalf("expected byte usage to decrease after smaller replacement: before=%d after=%d", beforeBytes, afterBytes)
	}
}

func TestDiffCache_SkipsImageDiff(t *testing.T) {
	cache := NewDiffCache(1024*1024, 512*1024)
	repo := "/repo/img"
	gen := cache.Generation(repo)
	key := CommitDiffCacheKey(repo, strings.Repeat("a", 40), "logo.png", "", false, false)

	res := DiffResult{
		Path:      "logo.png",
		IsBinary:  true,
		ImageDiff: &ImageDiff{New: &ImageBlob{DataURL: "data:image/png;base64,AAA", ByteSize: 3}},
	}
	if cache.SetIfGeneration(repo, gen, key, res) {
		t.Fatalf("expected imageDiff result to skip cache")
	}
	if entries, _ := cache.Stats(); entries != 0 {
		t.Fatalf("expected 0 cached entries, got %d", entries)
	}
}

func TestDiffCache_GenerationPreventsStaleWrite(t *testing.T) {
	cache := NewDiffCache(1024*1024, 512*1024)
	repoA := "/repo/a"
	repoB := "/repo/b"

	genA := cache.Generation(repoA)
	genB := cache.Generation(repoB)

	keyA := CommitDiffCacheKey(repoA, strings.Repeat("a", 40), "a.go", "", false, false)
	keyB := CommitDiffCacheKey(repoB, strings.Repeat("b", 40), "b.go", "", false, false)

	if !cache.SetIfGeneration(repoB, genB, keyB, DiffResult{Path: "b.go"}) {
		t.Fatalf("expected repoB insert to succeed")
	}

	// Simulate repoA removal while an in-flight read still holds genA.
	cache.InvalidateRepo(repoA)

	if cache.SetIfGeneration(repoA, genA, keyA, DiffResult{Path: "a.go"}) {
		t.Fatalf("expected stale write with old generation to be rejected")
	}
	if _, ok := cache.Get(keyA); ok {
		t.Fatalf("stale repoA entry should not be present")
	}
	if _, ok := cache.Get(keyB); !ok {
		t.Fatalf("repoB entry should be unaffected by repoA invalidation")
	}
}

func TestDiffCache_ConcurrentAccess(t *testing.T) {
	cache := NewDiffCache(64*1024, 8*1024)
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			repo := fmt.Sprintf("/repo/%d", id%3)
			for i := 0; i < 100; i++ {
				gen := cache.Generation(repo)
				key := CommitDiffCacheKey(repo, strings.Repeat("a", 40), fmt.Sprintf("f%d.go", i%10), "", false, false)
				cache.SetIfGeneration(repo, gen, key, DiffResult{Path: "f.go"})
				cache.Get(key)
				if i%25 == 0 {
					cache.InvalidateRepo(repo)
				}
			}
		}(g)
	}
	wg.Wait()
}
