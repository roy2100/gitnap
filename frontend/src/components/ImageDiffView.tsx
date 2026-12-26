import { signal, type Context, type ReadonlySignal } from "underreact";
import type { ImageBlob, ImageDiff } from "../../bindings/gitnap/internal/git/models";
import { FileWarning, MoveHorizontal } from "./Icons";

export type ImageDiffMode = "two-up" | "swipe" | "onion";

interface ImageDiffViewProps {
  imageDiff: ReadonlySignal<ImageDiff>;
  filePath: ReadonlySignal<string>;
  mode: ReadonlySignal<ImageDiffMode>;
  onForceLoad: () => void;
}

interface Dimensions {
  width: number;
  height: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatByteDelta(
  oldBytes: number,
  newBytes: number
): { label: string; kind: "add" | "del" | "same" } {
  const delta = newBytes - oldBytes;
  if (delta === 0) return { label: "0 B", kind: "same" };
  const sign = delta > 0 ? "+" : "-";
  return {
    label: `${sign}${formatBytes(Math.abs(delta))}`,
    kind: delta > 0 ? "add" : "del",
  };
}

function ImageCard(
  props: {
    blob: ImageBlob;
    badge: string;
    badgeKind: "add" | "del";
    alt: string;
    metaExtra?: { label: string; kind: "add" | "del" | "same" };
  },
  _ctx: Context
) {
  const dims = signal<Dimensions | null>(null);

  return (
    <div className="image-diff-card">
      <div className="image-diff-card-header">
        <span className={`image-diff-badge image-diff-badge-${props.badgeKind}`}>
          {props.badge}
        </span>
        <div className="image-diff-meta">
          {() => {
            const d = dims.get();
            if (!d) return null;
            return (
              <span className="image-diff-meta-item">
                {d.width} × {d.height}
              </span>
            );
          }}
          <span className="image-diff-meta-item">
            {formatBytes(props.blob.byteSize)}
          </span>
          {props.metaExtra && (
            <span
              className={`image-diff-delta image-diff-delta-${props.metaExtra.kind}`}
            >
              {props.metaExtra.label}
            </span>
          )}
        </div>
      </div>
      <div className="image-diff-stage image-checkerboard">
        <img
          src={props.blob.dataURL}
          alt={props.alt}
          className="image-diff-img"
          draggable={false}
          onLoad={(e) => {
            const img = e.currentTarget as HTMLImageElement;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              dims.set({ width: img.naturalWidth, height: img.naturalHeight });
            }
          }}
        />
      </div>
    </div>
  );
}

function SwipeCompare(
  props: {
    oldBlob: ImageBlob;
    newBlob: ImageBlob;
    filePath: string;
  },
  _ctx: Context
) {
  const position = signal(50);
  const dragging = signal(false);
  let stageEl: HTMLDivElement | null = null;

  const updateFromClientX = (clientX: number) => {
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    position.set(Math.max(0, Math.min(100, pct)));
  };

  const delta = formatByteDelta(props.oldBlob.byteSize, props.newBlob.byteSize);

  return (
    <div className="image-diff-compare-wrap">
      <div className="image-diff-compare-meta">
        <div className="image-diff-compare-pair">
          <span className="image-diff-badge image-diff-badge-del">
            Before · {formatBytes(props.oldBlob.byteSize)}
          </span>
          <span className="image-diff-compare-arrow" aria-hidden="true">
            →
          </span>
          <span className="image-diff-badge image-diff-badge-add">
            After · {formatBytes(props.newBlob.byteSize)}
          </span>
        </div>
        <span className={`image-diff-delta image-diff-delta-${delta.kind}`}>
          {delta.label}
        </span>
      </div>

      <div
        ref={(el) => {
          stageEl = el;
        }}
        className={() =>
          `image-swipe-stage image-checkerboard${dragging.get() ? " dragging" : ""}`
        }
        onPointerDown={(e) => {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          dragging.set(true);
          updateFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!dragging.peek()) return;
          updateFromClientX(e.clientX);
        }}
        onPointerUp={(e) => {
          const el = e.currentTarget as HTMLElement;
          if (el.hasPointerCapture(e.pointerId)) {
            el.releasePointerCapture(e.pointerId);
          }
          dragging.set(false);
        }}
        onPointerCancel={() => dragging.set(false)}
      >
        {/* Base layer: Before (right side visible from position% to 100%, so 0% = full Before) */}
        <div
          className="image-swipe-layer image-swipe-before-layer"
          style={() => ({ clipPath: `inset(0 0 0 ${position.get()}%)` })}
        >
          <img
            src={props.oldBlob.dataURL}
            alt={`${props.filePath} (Before)`}
            className="image-overlay-img"
            draggable={false}
          />
        </div>

        {/* Revealed layer: After (left side wiped in from 0% to position%, so 100% = full After) */}
        <div
          className="image-swipe-layer image-swipe-after-layer"
          style={() => ({ clipPath: `inset(0 ${100 - position.get()}% 0 0)` })}
        >
          <img
            src={props.newBlob.dataURL}
            alt={`${props.filePath} (After)`}
            className="image-overlay-img"
            draggable={false}
          />
        </div>

        <div
          className="image-swipe-divider"
          style={() => ({ left: `${position.get()}%` })}
        >
          <div className="image-swipe-handle" aria-hidden="true">
            <MoveHorizontal size={14} />
          </div>
        </div>
      </div>

      <div className="image-slider-controls">
        <span className="image-slider-label">Before</span>
        <input
          type="range"
          min={0}
          max={100}
          step={0.5}
          value={position}
          aria-label="Swipe comparison position"
          className="image-range-slider"
          onInput={(e) =>
            position.set(Number((e.currentTarget as HTMLInputElement).value))
          }
        />
        <span className="image-slider-label">After</span>
      </div>
    </div>
  );
}

function OnionSkinCompare(
  props: {
    oldBlob: ImageBlob;
    newBlob: ImageBlob;
    filePath: string;
  },
  _ctx: Context
) {
  const opacity = signal(50);
  const delta = formatByteDelta(props.oldBlob.byteSize, props.newBlob.byteSize);

  return (
    <div className="image-diff-compare-wrap">
      <div className="image-diff-compare-meta">
        <div className="image-diff-compare-pair">
          <span className="image-diff-badge image-diff-badge-del">
            Before · {formatBytes(props.oldBlob.byteSize)}
          </span>
          <span className="image-diff-compare-arrow" aria-hidden="true">
            →
          </span>
          <span className="image-diff-badge image-diff-badge-add">
            After · {formatBytes(props.newBlob.byteSize)}
          </span>
        </div>
        <span className={`image-diff-delta image-diff-delta-${delta.kind}`}>
          {delta.label}
        </span>
      </div>

      <div className="image-onion-stage image-checkerboard">
        <img
          src={props.oldBlob.dataURL}
          alt={`${props.filePath} (Before)`}
          className="image-overlay-img"
          draggable={false}
        />
        <img
          src={props.newBlob.dataURL}
          alt={`${props.filePath} (After)`}
          className="image-overlay-img image-onion-top"
          style={() => ({ opacity: String(opacity.get() / 100) })}
          draggable={false}
        />
      </div>

      <div className="image-slider-controls">
        <span className="image-slider-label">Before</span>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={opacity}
          aria-label="Onion skin opacity"
          className="image-range-slider"
          onInput={(e) =>
            opacity.set(Number((e.currentTarget as HTMLInputElement).value))
          }
        />
        <span className="image-slider-label">
          After ({opacity}%)
        </span>
      </div>
    </div>
  );
}

export function ImageDiffView(props: ImageDiffViewProps, _ctx: Context) {
  return (
    <>
      {() => {
        const imageDiff = props.imageDiff.get();
        const filePath = props.filePath.get();
        const mode = props.mode.get();

        if (imageDiff.tooLarge) {
          const limitLabel = imageDiff.maxBytes
            ? formatBytes(imageDiff.maxBytes)
            : "10 MB";
          return (
            <div className="center-state">
              <FileWarning size={28} color="var(--warning-fg)" />
              <h3 className="center-state-title">Large image hidden</h3>
              <p className="center-state-desc">
                Image exceeds the {limitLabel} automatic preview limit.
              </p>
              <button type="button" className="btn" onClick={props.onForceLoad}>
                Load anyway
              </button>
            </div>
          );
        }

        const oldBlob = imageDiff.old ?? null;
        const newBlob = imageDiff.new ?? null;

        if (!oldBlob && !newBlob) {
          return (
            <div className="center-state">
              <FileWarning size={28} color="var(--text-muted)" />
              <h3 className="center-state-title">Image unavailable</h3>
              <p className="center-state-desc">
                Could not load preview data for this image.
              </p>
            </div>
          );
        }

        if (oldBlob && newBlob) {
          if (mode === "swipe") {
            return (
              <div className="image-diff-scroll">
                <SwipeCompare
                  oldBlob={oldBlob}
                  newBlob={newBlob}
                  filePath={filePath}
                />
              </div>
            );
          }
          if (mode === "onion") {
            return (
              <div className="image-diff-scroll">
                <OnionSkinCompare
                  oldBlob={oldBlob}
                  newBlob={newBlob}
                  filePath={filePath}
                />
              </div>
            );
          }
          const delta = formatByteDelta(oldBlob.byteSize, newBlob.byteSize);
          return (
            <div className="image-diff-scroll">
              <div className="image-diff-two-up">
                <ImageCard
                  blob={oldBlob}
                  badge="Before"
                  badgeKind="del"
                  alt={`${filePath} (Before)`}
                />
                <ImageCard
                  blob={newBlob}
                  badge="After"
                  badgeKind="add"
                  alt={`${filePath} (After)`}
                  metaExtra={delta}
                />
              </div>
            </div>
          );
        }

        if (newBlob) {
          return (
            <div className="image-diff-scroll">
              <div className="image-diff-single">
                <ImageCard
                  blob={newBlob}
                  badge="Added"
                  badgeKind="add"
                  alt={filePath}
                />
              </div>
            </div>
          );
        }

        return (
          <div className="image-diff-scroll">
            <div className="image-diff-single">
              <ImageCard
                blob={oldBlob!}
                badge="Deleted"
                badgeKind="del"
                alt={filePath}
              />
            </div>
          </div>
        );
      }}
    </>
  );
}
