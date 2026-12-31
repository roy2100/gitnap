# GitNap Vision

> **A calm, instant, local-first Git companion for macOS — without the Electron tax.**

GitNap exists for developers who trust the `git` CLI, care about visual clarity when reviewing changes and history, and refuse to run a 500 MB browser just to see a diff.

---

## Mission

Make everyday Git inspection, committing, and multi-repository awareness effortless on macOS — fast enough to feel native, quiet enough to keep you in flow, and honest enough to never get between you and real `git`.

## Vision

Be the default lightweight Git desktop companion for macOS developers: the tool you leave open all day to review diffs, manage branches and tags, commit with confidence, and see your momentum across repositories — while your terminal and editor stay first-class citizens.

---

## Core Values

Every architectural and product decision in GitNap is guided by six principles. When trade-offs arise, we favor the left over the right.

### 1. Speed & Lightness Over Feature Bloat
Software you open fifty times a day should launch in milliseconds, stay silent in memory, and scroll smoothly through massive diffs. We build with native Swift (`WKWebView`), Go, and zero-VDOM `underreact` so GitNap feels like a crafted macOS utility — never a sluggish web app in a Chromium wrapper.

### 2. Real `git` as the Single Source of Truth
GitNap delegates to the user's `git` CLI rather than reimplementing Git internals. Your `.gitconfig`, SSH keys, GPG signing, hooks, and mental model work identically in GitNap and in your terminal. If `git` can't or won't do it cleanly, GitNap won't fake it.

### 3. Non-Invasive & Safe by Default
Looking should never change anything. All inspection queries run with `GIT_OPTIONAL_LOCKS=0` so GitNap never locks `.git/index` or interferes with your editor, build tools, or terminal. Every state-changing action is explicit, predictable, and — whenever Git allows — reversible.

### 4. Local-First, Zero Account Lock-In
GitNap works 100% offline with any Git repository — GitHub, GitLab, Bitbucket, self-hosted servers, or purely local folders. No OAuth sign-in walls, no vendor lock-in, no telemetry, and no cloud services required to use the app.

### 5. Calm, Focused Craft
Visual restraint is a feature. GitNap prioritizes typography, whitespace, and clear hierarchy so your eyes go straight to what changed and where `HEAD` stands — never buried under crowded toolbars, noisy commit graphs, or modal sprawl.

### 6. Companion, Not a Walled Garden
GitNap does not try to replace your editor, your terminal, or your Git hosting platform. It focuses on the visual moments where a GUI genuinely beats the CLI, and hands off cleanly to Finder, your editor, your terminal, or your browser when another tool is better suited.

---

## Product Boundaries

Clarity on what we **won't** build protects what makes GitNap worth using.

### In Scope
- **Best-in-class diff reading**: Unified and split diffs, syntax highlighting, word-level inline diffs, visual image diffs, whitespace controls, in-diff search, and graceful handling of huge/binary files.
- **Everyday local Git workflows**: Selective file and hunk commits, amend/undo last commit, safe discard, stash, local & remote branch workflows, tag visibility and management, and remote fetch/pull/push.
- **Clear history & cross-repo awareness**: Fast virtualized commit history, ref/tag badges, commit search, multi-repository switching, and cross-repo activity/contribution insights.
- **Native macOS ergonomics**: Keyboard-first navigation, automatic file-system watching, native dialogs, and one-click handoff to external apps and remote URLs.

### Explicitly Out of Scope (Non-Goals)
- **Cloud forge platform UI**: No GitHub/GitLab account login, pull request review threads, issue trackers, or CI/Actions dashboards. One-click *Open in Remote* bridges to the browser cleanly.
- **Kitchen-sink Git power-IDE**: No intricate interactive-rebase DAG editors, submodule matrices, or obscure Git plumbing forms. For rare surgery, the terminal is already superior.
- **Built-in code or merge-conflict editor**: We surface conflicts clearly and open them in your editor of choice rather than shipping a second-rate editor.
- **Cross-platform lowest common denominator**: We optimize unapologetically for macOS rather than diluting native polish for multi-OS parity.

---

## Feature Decision Filter

Before adding any new capability to GitNap, evaluate it against four questions:

1. **Frequency** — Does this serve a daily or weekly local Git workflow, or an edge case better handled in the terminal?
2. **Purity** — Does it stay local-first, zero-account, and backed cleanly by the `git` CLI?
3. **Weight** — Can we ship it without regressing startup speed, memory footprint, or visual calm?
4. **Safety** — If it mutates the repository, is the action explicit, understandable, and safe to recover from?

If a proposal fails these checks, it does not belong in GitNap — even if other Git GUIs have it.
