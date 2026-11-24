package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

const (
	defaultGitTimeout = 15 * time.Second
	networkGitTimeout = 60 * time.Second
)

// GitError wraps an error returned by the git CLI including exit code and stderr.
type GitError struct {
	Args     []string
	ExitCode int
	Stderr   string
	Err      error
}

func (e *GitError) Error() string {
	msg := strings.TrimSpace(e.Stderr)
	if msg == "" {
		return fmt.Sprintf("git %s failed (exit %d): %v", strings.Join(e.Args, " "), e.ExitCode, e.Err)
	}
	return fmt.Sprintf("git %s: %s", strings.Join(e.Args, " "), msg)
}

func (e *GitError) Unwrap() error {
	return e.Err
}

func runGit(ctx context.Context, repoPath string, args ...string) ([]byte, error) {
	return runGitWithTimeout(ctx, repoPath, defaultGitTimeout, nil, args...)
}

// runGitNetwork executes remote-facing git commands with a longer timeout and
// terminal prompts disabled so credential prompts never block indefinitely.
func runGitNetwork(ctx context.Context, repoPath string, args ...string) ([]byte, error) {
	return runGitWithTimeout(ctx, repoPath, networkGitTimeout, []string{"GIT_TERMINAL_PROMPT=0"}, args...)
}

func runGitWithTimeout(ctx context.Context, repoPath string, timeout time.Duration, extraEnv []string, args ...string) ([]byte, error) {
	if ctx == nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.Background(), timeout)
		defer cancel()
	}

	fullArgs := make([]string, 0, len(args)+5)
	if repoPath != "" {
		fullArgs = append(fullArgs, "-C", repoPath)
	}
	fullArgs = append(fullArgs, "-c", "core.quotepath=false", "--literal-pathspecs")
	fullArgs = append(fullArgs, args...)

	cmd := exec.CommandContext(ctx, "git", fullArgs...)
	// Prevent git from taking index.lock on read-only queries or localizing messages.
	env := append(os.Environ(),
		"GIT_OPTIONAL_LOCKS=0",
		"LC_ALL=C",
		"GIT_PAGER=cat",
	)
	if len(extraEnv) > 0 {
		env = append(env, extraEnv...)
	}
	cmd.Env = env

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		exitCode := -1
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			exitCode = exitErr.ExitCode()
		}
		return stdout.Bytes(), &GitError{
			Args:     args,
			ExitCode: exitCode,
			Stderr:   stderr.String(),
			Err:      err,
		}
	}

	return stdout.Bytes(), nil
}
