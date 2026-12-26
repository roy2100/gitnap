import { isSignal, type Context, type ReadonlySignal } from "underreact";

interface StatusBadgeProps {
  status: string | ReadonlySignal<string> | (() => string);
}

const TITLE_MAP: Record<string, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
  C: "Copied",
  "?": "Untracked",
  U: "Conflicted",
  T: "Type changed",
};

export function StatusBadge(props: StatusBadgeProps, _ctx: Context) {
  const getStatus = () => {
    const s = props.status;
    if (isSignal(s)) return s.get() || "M";
    if (typeof s === "function") return s() || "M";
    return s || "M";
  };

  return (
    <span
      className={() => {
        const normalized = getStatus();
        return normalized === "?"
          ? "status-badge status-untracked"
          : `status-badge status-${normalized}`;
      }}
      title={() => {
        const normalized = getStatus();
        return TITLE_MAP[normalized] ?? normalized;
      }}
    >
      {() => {
        const normalized = getStatus();
        return normalized === "?" ? "+" : normalized;
      }}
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
