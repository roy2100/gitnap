package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"strings"
	"time"
)

const (
	defaultGitTimeout   = 15 * time.Second
	networkGitTimeout   = 60 * time.Second
	slowGitCmdThreshold = 2 * time.Second
)

func logGitCommand(repoPath string, args []string, start time.Time, exitCode int, err error) {
	elapsed := time.Since(start)
	level := slog.LevelDebug
	if elapsed >= slowGitCmdThreshold {
		level = slog.LevelWarn
	}
	if !slog.Default().Enabled(context.Background(), level) {
		return
	}
	cmdName := ""
	if len(args) > 0 {
		cmdName = args[0]
	}
	attrs := []any{
		"cmd", cmdName,
		"duration_ms", elapsed.Milliseconds(),
		"exit_code", exitCode,
	}
	if repoPath != "" {
		attrs = append(attrs, "repo", repoPath)
	}
	if err != nil {
		attrs = append(attrs, "err", err)
	}
	slog.Log(context.Background(), level, "git command", attrs...)
}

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

// runGitBounded streams git stdout and stops as soon as byte or line limits
// are exceeded, killing the child process. The truncated output is returned
// with a nil error so ParseUnifiedDiff immediately reports IsTooLarge
// without ever buffering a multi-MB diff. Binary header markers short-circuit
// even earlier since binary diffs need no further output.
func runGitBounded(ctx context.Context, repoPath string, maxBytes, maxLines int, args ...string) ([]byte, error) {
	start := time.Now()
	if ctx == nil {
		ctx = context.Background()
	}
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, defaultGitTimeout)
		defer cancel()
	}

	fullArgs := make([]string, 0, len(args)+5)
	if repoPath != "" {
		fullArgs = append(fullArgs, "-C", repoPath)
	}
	fullArgs = append(fullArgs, "-c", "core.quotepath=false", "--literal-pathspecs")
	fullArgs = append(fullArgs, args...)

	cmd := exec.CommandContext(ctx, "git", fullArgs...)
	env := append(os.Environ(),
		"GIT_OPTIONAL_LOCKS=0",
		"LC_ALL=C",
		"GIT_PAGER=cat",
	)
	cmd.Env = env

	var stderr bytes.Buffer
	cmd.Stderr = &stderr

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		gitErr := &GitError{Args: args, ExitCode: -1, Stderr: stderr.String(), Err: err}
		logGitCommand(repoPath, args, start, -1, gitErr)
		return nil, gitErr
	}

	var out bytes.Buffer
	newlines := 0
	chunk := make([]byte, 32*1024)
	for {
		n, readErr := stdout.Read(chunk)
		if n > 0 {
			out.Write(chunk[:n])
			newlines += bytes.Count(chunk[:n], []byte{'\n'})
			// Binary diffs need no further output once the marker is visible.
			if out.Len() >= len("Binary files ") && out.Len() < 16384 &&
				(bytes.Contains(out.Bytes(), []byte("Binary files ")) ||
					bytes.Contains(out.Bytes(), []byte("GIT binary patch"))) {
				_ = cmd.Process.Kill()
				break
			}
			if out.Len() > maxBytes || newlines > maxLines {
				_ = cmd.Process.Kill()
				break
			}
		}
		if readErr != nil {
			break
		}
	}

	waitErr := cmd.Wait()
	data := out.Bytes()
	if out.Len() > maxBytes || newlines > maxLines ||
		bytes.Contains(data, []byte("Binary files ")) ||
		bytes.Contains(data, []byte("GIT binary patch")) {
		// Truncated or binary-short-circuited output is not an error: the
		// caller maps it to IsTooLarge / IsBinary without parsing.
		logGitCommand(repoPath, args, start, 0, nil)
		return data, nil
	}
	if waitErr != nil {
		exitCode := -1
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			exitCode = exitErr.ExitCode()
		}
		gitErr := &GitError{
			Args:     args,
			ExitCode: exitCode,
			Stderr:   stderr.String(),
			Err:      waitErr,
		}
		logGitCommand(repoPath, args, start, exitCode, gitErr)
		return data, gitErr
	}
	logGitCommand(repoPath, args, start, 0, nil)
	return data, nil
}

func runGitWithTimeout(ctx context.Context, repoPath string, timeout time.Duration, extraEnv []string, args ...string) ([]byte, error) {
	start := time.Now()
	if ctx == nil {
		ctx = context.Background()
	}
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, timeout)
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
		gitErr := &GitError{
			Args:     args,
			ExitCode: exitCode,
			Stderr:   stderr.String(),
			Err:      err,
		}
		logGitCommand(repoPath, args, start, exitCode, gitErr)
		return stdout.Bytes(), gitErr
	}

	logGitCommand(repoPath, args, start, 0, nil)
	return stdout.Bytes(), nil
}
