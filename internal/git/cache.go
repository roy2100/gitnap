package git

import (
	"container/list"
	"sync"
)

const (
	// DefaultDiffCacheMaxBytes caps total cached commit DiffResults in Go memory.
	DefaultDiffCacheMaxBytes = 32 * 1024 * 1024
	// DefaultDiffCacheMaxEntryBytes prevents a single oversized forced diff from evicting the whole cache.
	DefaultDiffCacheMaxEntryBytes = 4 * 1024 * 1024
)

type diffCacheEntry struct {
	key        string
	repoPrefix string
	value      DiffResult
	bytes      int
}

// DiffCache is a thread-safe, byte-budgeted LRU cache for immutable commit
// DiffResults. It uses per-repository generation counters so an in-flight read
// cannot re-insert stale entries after an invalidation (e.g. RemoveRepo).
type DiffCache struct {
	mu            sync.Mutex
	maxBytes      int
	maxEntryBytes int
	totalBytes    int
	ll            *list.List
	entries       map[string]*list.Element
	repoGen       map[string]uint64
}

// NewDiffCache creates a byte-budgeted DiffCache.
func NewDiffCache(maxBytes, maxEntryBytes int) *DiffCache {
	if maxBytes <= 0 {
		maxBytes = DefaultDiffCacheMaxBytes
	}
	if maxEntryBytes <= 0 || maxEntryBytes > maxBytes {
		maxEntryBytes = min(DefaultDiffCacheMaxEntryBytes, maxBytes)
	}
	return &DiffCache{
		maxBytes:      maxBytes,
		maxEntryBytes: maxEntryBytes,
		ll:            list.New(),
		entries:       make(map[string]*list.Element),
		repoGen:       make(map[string]uint64),
	}
}

// IsCanonicalCommitSHA returns true only for full 40-hex (SHA-1) or 64-hex
// (SHA-256) commit object IDs, preventing mutable refs (HEAD, branches) or
// abbreviated hashes from entering the immutable commit diff cache.
func IsCanonicalCommitSHA(hash string) bool {
	if len(hash) != 40 && len(hash) != 64 {
		return false
	}
	for i := 0; i < len(hash); i++ {
		c := hash[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// CommitDiffCacheKey builds a deterministic cache key for a commit file diff.
func CommitDiffCacheKey(repoPath, hash, filePath, oldPath string, ignoreWhitespace, forceLoad bool) string {
	ws := "0"
	if ignoreWhitespace {
		ws = "1"
	}
	fl := "0"
	if forceLoad {
		fl = "1"
	}
	return repoPath + "\x00" + hash + "\x00" + filePath + "\x00" + oldPath + "\x00" + ws + "\x00" + fl
}

// EstimateDiffResultBytes estimates the in-memory footprint of a DiffResult
// including struct headers, slice backing capacities, strings, and key bytes.
func EstimateDiffResultBytes(key string, res DiffResult) int {
	// Base struct + map/list node overhead.
	size := 256 + len(key) + len(res.Path) + len(res.OldPath) + len(res.Status) + len(res.Message)
	size += cap(res.Hunks) * 64
	for i := range res.Hunks {
		h := &res.Hunks[i]
		size += len(h.Header) + cap(h.Lines)*64
		for j := range h.Lines {
			l := &h.Lines[j]
			size += len(l.Type) + len(l.Content) + cap(l.Segments)*40
			for k := range l.Segments {
				size += len(l.Segments[k].Text) + len(l.Segments[k].Token)
			}
		}
	}
	return size
}

// Generation returns the current invalidation generation for repoPath.
func (c *DiffCache) Generation(repoPath string) uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.repoGen[repoPath]
}

// Get retrieves a cached DiffResult and marks it as most recently used.
func (c *DiffCache) Get(key string) (DiffResult, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	elem, ok := c.entries[key]
	if !ok {
		return DiffResult{}, false
	}
	c.ll.MoveToFront(elem)
	return elem.Value.(*diffCacheEntry).value, true
}

// SetIfGeneration inserts res into the cache only if repoPath's generation
// still equals expectedGen, res has no ImageDiff payload, and its estimated
// size fits within maxEntryBytes.
func (c *DiffCache) SetIfGeneration(repoPath string, expectedGen uint64, key string, res DiffResult) bool {
	if res.ImageDiff != nil {
		return false
	}
	approxBytes := EstimateDiffResultBytes(key, res)
	if approxBytes > c.maxEntryBytes {
		return false
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	if c.repoGen[repoPath] != expectedGen {
		return false
	}

	if elem, ok := c.entries[key]; ok {
		entry := elem.Value.(*diffCacheEntry)
		c.totalBytes -= entry.bytes
		entry.value = res
		entry.bytes = approxBytes
		c.totalBytes += approxBytes
		c.ll.MoveToFront(elem)
	} else {
		entry := &diffCacheEntry{
			key:        key,
			repoPrefix: repoPath + "\x00",
			value:      res,
			bytes:      approxBytes,
		}
		elem := c.ll.PushFront(entry)
		c.entries[key] = elem
		c.totalBytes += approxBytes
	}

	c.evictLocked()
	return true
}

// InvalidateRepo bumps repoPath's generation counter and evicts all cached
// entries belonging to that repository.
func (c *DiffCache) InvalidateRepo(repoPath string) {
	if repoPath == "" {
		return
	}
	prefix := repoPath + "\x00"
	c.mu.Lock()
	defer c.mu.Unlock()

	c.repoGen[repoPath]++
	for elem := c.ll.Front(); elem != nil; {
		next := elem.Next()
		entry := elem.Value.(*diffCacheEntry)
		if entry.repoPrefix == prefix {
			c.removeElementLocked(elem)
		}
		elem = next
	}
}

// Stats returns current entry count and tracked byte usage (for tests/metrics).
func (c *DiffCache) Stats() (entries int, bytes int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.entries), c.totalBytes
}

func (c *DiffCache) evictLocked() {
	for c.totalBytes > c.maxBytes {
		back := c.ll.Back()
		if back == nil {
			break
		}
		c.removeElementLocked(back)
	}
}

func (c *DiffCache) removeElementLocked(elem *list.Element) {
	entry := elem.Value.(*diffCacheEntry)
	delete(c.entries, entry.key)
	c.ll.Remove(elem)
	c.totalBytes -= entry.bytes
}
