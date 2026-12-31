package git

// SyncStatus describes the current branch's remote tracking and ahead/behind state.
type SyncStatus struct {
	HasUpstream bool   `json:"hasUpstream"`
	Upstream    string `json:"upstream,omitempty"`
	Remote      string `json:"remote,omitempty"`
	Ahead       int    `json:"ahead"`
	Behind      int    `json:"behind"`
}

// RepoInfo describes the current state of a local Git repository.
type RepoInfo struct {
	Path         string     `json:"path"`
	Name         string     `json:"name"`
	Branch       string     `json:"branch"`
	IsDetached   bool       `json:"isDetached"`
	HasCommits   bool       `json:"hasCommits"`
	ChangedCount int        `json:"changedCount"`
	Sync         SyncStatus `json:"sync"`
}

// RepoSnapshot bundles repository metadata and working-tree changes from a
// single `git status --porcelain=v2 --branch -z -uall` invocation.
type RepoSnapshot struct {
	Info    RepoInfo      `json:"info"`
	Changes []ChangedFile `json:"changes"`
}

// BranchInfo describes a single local branch.
type BranchInfo struct {
	Name         string `json:"name"`
	IsCurrent    bool   `json:"isCurrent"`
	LastActive   string `json:"lastActive"`
	LastActiveAt int64  `json:"lastActiveAt"`
}

// BranchList is the branch switcher payload: local and remote branches plus context.
type BranchList struct {
	Branches       []BranchInfo `json:"branches"`
	RemoteBranches []BranchInfo `json:"remoteBranches,omitempty"`
	Current        string       `json:"current"`
	DefaultBranch  string       `json:"defaultBranch"`
}

// DiscardTarget identifies a working-tree file to discard.
type DiscardTarget struct {
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
	Status  string `json:"status"`
}

// UndoCommitResult is returned by UndoLastCommit so the UI can refill the commit composer.
type UndoCommitResult struct {
	Info        RepoInfo `json:"info"`
	Summary     string   `json:"summary"`
	Description string   `json:"description"`
}

// ChangedFile represents a single working-tree or staged change (GitHub Desktop unified model).
type ChangedFile struct {
	Path      string `json:"path"`
	OldPath   string `json:"oldPath,omitempty"`
	Status    string `json:"status"`    // M, A, D, R, C, ?, U
	Staged    bool   `json:"staged"`
	Unstaged  bool   `json:"unstaged"`
	RawStatus string `json:"rawStatus"`
}

// CommitSummary represents a single commit row in the History list.
type CommitSummary struct {
	Hash         string `json:"hash"`
	ShortHash    string `json:"shortHash"`
	Subject      string `json:"subject"`
	Author       string `json:"author"`
	Email        string `json:"email"`
	DateISO      string   `json:"dateISO"`
	RelativeDate string   `json:"relativeDate"`
	Unpushed     bool     `json:"unpushed"`
	Tags         []string `json:"tags,omitempty"`
}

// CommitFile represents a file modified inside a specific commit.
type CommitFile struct {
	Path      string `json:"path"`
	OldPath   string `json:"oldPath,omitempty"`
	Status    string `json:"status"` // M, A, D, R, C, T
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	IsBinary  bool   `json:"isBinary"`
}

// CommitDetail holds metadata and changed files for a selected commit.
type CommitDetail struct {
	Hash      string       `json:"hash"`
	ShortHash string       `json:"shortHash"`
	Subject   string       `json:"subject"`
	Body      string       `json:"body"`
	Author    string       `json:"author"`
	Email     string       `json:"email"`
	DateISO   string       `json:"dateISO"`
	Additions int          `json:"additions"`
	Deletions int          `json:"deletions"`
	Tags      []string     `json:"tags,omitempty"`
	Files     []CommitFile `json:"files"`
}

// DiffSegment is an inline slice of a diff line, carrying inline word-diff
// change status and an optional syntax-highlight CSS token class code.
type DiffSegment struct {
	Text    string `json:"text"`
	Changed bool   `json:"changed,omitempty"`
	Token   string `json:"t,omitempty"`
}

// DiffLine represents a single line in a diff hunk.
type DiffLine struct {
	Type     string        `json:"type"` // "context", "add", "del"
	OldLine  int           `json:"oldLine"`
	NewLine  int           `json:"newLine"`
	Content  string        `json:"content"`
	Segments []DiffSegment `json:"segments,omitempty"`
}

// DiffHunk represents a contiguous @@ ... @@ section in a diff.
type DiffHunk struct {
	Header   string     `json:"header"`
	OldStart int        `json:"oldStart"`
	OldCount int        `json:"oldCount"`
	NewStart int        `json:"newStart"`
	NewCount int        `json:"newCount"`
	Lines    []DiffLine `json:"lines"`
}

// ImageBlob holds a single version (old or new) of a previewable image asset.
type ImageBlob struct {
	DataURL  string `json:"dataURL"`
	MimeType string `json:"mimeType"`
	ByteSize int    `json:"byteSize"`
}

// ImageDiff carries before/after image payloads for visual diff preview.
type ImageDiff struct {
	Old      *ImageBlob `json:"old,omitempty"`
	New      *ImageBlob `json:"new,omitempty"`
	TooLarge bool       `json:"tooLarge,omitempty"`
	MaxBytes int        `json:"maxBytes,omitempty"`
}

// DiffResult contains parsed diff hunks or fallback states (binary, too large, empty/mode-only).
type DiffResult struct {
	Path       string     `json:"path"`
	OldPath    string     `json:"oldPath,omitempty"`
	Status     string     `json:"status"`
	IsBinary   bool       `json:"isBinary"`
	IsTooLarge bool       `json:"isTooLarge"`
	ByteSize   int        `json:"byteSize"`
	LineCount  int        `json:"lineCount"`
	Additions  int        `json:"additions"`
	Deletions  int        `json:"deletions"`
	Message    string     `json:"message,omitempty"`
	Hunks      []DiffHunk `json:"hunks"`
	ImageDiff  *ImageDiff `json:"imageDiff,omitempty"`
}

// ActivityRepoSpec identifies a local repository to include in contribution aggregation.
type ActivityRepoSpec struct {
	Path string `json:"path"`
	Name string `json:"name"`
}

// ActivityAuthor summarizes a commit author across the scanned repositories.
type ActivityAuthor struct {
	Name    string `json:"name"`
	Email   string `json:"email"`
	Commits int    `json:"commits"`
}

// ContributionDay represents one calendar day in the contribution heatmap.
type ContributionDay struct {
	Date  string `json:"date"` // YYYY-MM-DD in local time
	Count int    `json:"count"`
	Level int    `json:"level"` // 0..4 intensity scale
}

// ActivityRepoBreakdown reports commit volume for a single repository within a period.
type ActivityRepoBreakdown struct {
	RepoPath string `json:"repoPath"`
	RepoName string `json:"repoName"`
	Commits  int    `json:"commits"`
}

// ActivityCommit is a lightweight commit entry shown when expanding a repository
// row inline inside the Contributions / Activity timeline.
type ActivityCommit struct {
	Hash      string `json:"hash"`
	ShortHash string `json:"shortHash"`
	Subject   string `json:"subject"`
	Author    string `json:"author"`
	DateISO   string `json:"dateISO"`
	DateLabel string `json:"dateLabel"`
}

// ActivityMonth groups repository commit breakdowns for one calendar month.
type ActivityMonth struct {
	MonthKey     string                  `json:"monthKey"` // YYYY-MM
	Label        string                  `json:"label"`    // e.g. "August 2026"
	TotalCommits int                     `json:"totalCommits"`
	RepoCount    int                     `json:"repoCount"`
	Repos        []ActivityRepoBreakdown `json:"repos"`
}

// ContributionReport is the aggregated payload for the Contributions / Activity view.
type ContributionReport struct {
	StartDate       string                             `json:"startDate"`
	EndDate         string                             `json:"endDate"`
	Year            int                                `json:"year"` // 0 = rolling last year
	AvailableYears  []int                              `json:"availableYears"`
	Authors         []ActivityAuthor                   `json:"authors"`
	TotalCommits    int                                `json:"totalCommits"`
	ActiveDays      int                                `json:"activeDays"`
	ActiveRepos     int                                `json:"activeRepos"`
	TopRepoName     string                             `json:"topRepoName"`
	CurrentStreak   int                                `json:"currentStreak"`
	LongestStreak   int                                `json:"longestStreak"`
	BusiestDay      string                             `json:"busiestDay"`
	BusiestDayCount int                                `json:"busiestDayCount"`
	Days            []ContributionDay                  `json:"days"`
	Months          []ActivityMonth                    `json:"months"`
	DayDetails      map[string][]ActivityRepoBreakdown `json:"dayDetails"`
	RepoCount       int                                `json:"repoCount"`
	SkippedRepos    int                                `json:"skippedRepos"`
}
