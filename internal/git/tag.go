package git

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// getTagsByCommit returns a map from peeled commit SHA to tag short names,
// ordered by most recent creator date first. Handles both lightweight tags
// (where *objectname is empty) and annotated tags (where *objectname is the
// target commit SHA).
func getTagsByCommit(top string) map[string][]string {
	out, err := runGit(context.Background(), top,
		"for-each-ref",
		"--sort=-creatordate",
		"--format=%(objectname)%00%(*objectname)%00%(refname:short)",
		"refs/tags",
	)
	if err != nil || len(out) == 0 {
		return nil
	}

	tagsByCommit := make(map[string][]string)
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSuffix(line, "\x00")
		if line == "" {
			continue
		}
		fields := strings.SplitN(line, "\x00", 3)
		if len(fields) < 3 {
			continue
		}
		objHash := strings.TrimSpace(fields[0])
		peeledHash := strings.TrimSpace(fields[1])
		name := strings.TrimSpace(fields[2])
		if name == "" {
			continue
		}
		target := objHash
		if peeledHash != "" {
			target = peeledHash
		}
		if target == "" {
			continue
		}
		tagsByCommit[target] = append(tagsByCommit[target], name)
	}
	return tagsByCommit
}

// getCommitTags returns all local tags pointing at the given commit hash.
func getCommitTags(top, hash string) []string {
	out, err := runGit(context.Background(), top, "tag", "--points-at", hash)
	if err != nil || len(out) == 0 {
		return nil
	}
	var tags []string
	for _, line := range strings.Split(string(out), "\n") {
		name := strings.TrimSpace(line)
		if name != "" {
			tags = append(tags, name)
		}
	}
	return tags
}

func validateTagName(top, tag string) (string, error) {
	name := strings.TrimSpace(tag)
	if name == "" || strings.HasPrefix(name, "-") {
		return "", errors.New("invalid tag name")
	}
	if _, err := runGit(context.Background(), top,
		"check-ref-format", "refs/tags/"+name); err != nil {
		return "", fmt.Errorf("invalid tag name %q", name)
	}
	return name, nil
}

// CreateTag creates a lightweight tag (when message is empty) or an annotated
// tag (when message is non-empty) pointing at targetHash (or HEAD if empty).
func CreateTag(path, name, targetHash, message string) error {
	top, err := ValidateRepo(path)
	if err != nil {
		return err
	}

	tagName, err := validateTagName(top, name)
	if err != nil {
		return err
	}

	target := strings.TrimSpace(targetHash)
	if target != "" && strings.HasPrefix(target, "-") {
		return errors.New("invalid commit target")
	}

	trimmedMsg := strings.TrimSpace(message)
	args := []string{"tag"}
	if trimmedMsg != "" {
		args = append(args, "-a", "-m", trimmedMsg)
	}
	args = append(args, "--", tagName)
	if target != "" {
		args = append(args, target)
	}

	_, err = runGit(context.Background(), top, args...)
	return err
}

// DeleteTag deletes a local tag by name (`git tag -d -- <name>`).
func DeleteTag(path, name string) error {
	top, err := ValidateRepo(path)
	if err != nil {
		return err
	}

	tagName, err := validateTagName(top, name)
	if err != nil {
		return err
	}

	_, err = runGit(context.Background(), top, "tag", "-d", "--", tagName)
	return err
}

// PushTag pushes a single local tag to the repository's configured remote.
func PushTag(path, name string) error {
	top, err := ValidateRepo(path)
	if err != nil {
		return err
	}

	tagName, err := validateTagName(top, name)
	if err != nil {
		return err
	}

	info, err := GetRepoInfo(top)
	if err != nil {
		return err
	}
	remote := info.Sync.Remote
	if remote == "" {
		return errors.New("no remote configured")
	}

	_, err = runGitNetwork(context.Background(), top, "push", remote, "refs/tags/"+tagName)
	return err
}
