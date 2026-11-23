interface StatusBadgeProps {
  status: string;
}

export function StatusBadge({ status }: StatusBadgeProps) {
  const normalized = status || "M";
  const cls =
    normalized === "?"
      ? "status-badge status-untracked"
      : `status-badge status-${normalized}`;
  const label = normalized === "?" ? "+" : normalized;
  const titleMap: Record<string, string> = {
    M: "Modified",
    A: "Added",
    D: "Deleted",
    R: "Renamed",
    C: "Copied",
    "?": "Untracked",
    U: "Conflicted",
    T: "Type changed",
  };
  return (
    <span className={cls} title={titleMap[normalized] ?? normalized}>
      {label}
    </span>
  );
}

export function splitPath(filePath: string): { dir: string; base: string } {
  const idx = filePath.lastIndexOf("/");
  if (idx < 0) {
    return { dir: "", base: filePath };
  }
  return {
    dir: filePath.slice(0, idx + 1),
    base: filePath.slice(idx + 1),
  };
}
