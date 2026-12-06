import { useCallback, useEffect, useRef, useState } from "react";
import { FileWarning, MoveHorizontal } from "lucide-react";
import type { ImageBlob, ImageDiff } from "../../bindings/gitnap/internal/git/models";

export type ImageDiffMode = "two-up" | "swipe" | "onion";

interface ImageDiffViewProps {
  imageDiff: ImageDiff;
  filePath: string;
  mode: ImageDiffMode;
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

function formatByteDelta(oldBytes: number, newBytes: number): { label: string; kind: "add" | "del" | "same" } {
  const delta = newBytes - oldBytes;
  if (delta === 0) return { label: "0 B", kind: "same" };
  const sign = delta > 0 ? "+" : "-";
  return {
    label: `${sign}${formatBytes(Math.abs(delta))}`,
    kind: delta > 0 ? "add" : "del",
  };
}

function ImageCard({
  blob,
  badge,
  badgeKind,
  alt,
  metaExtra,
}: {
  blob: ImageBlob;
  badge: string;
  badgeKind: "add" | "del";
  alt: string;
  metaExtra?: { label: string; kind: "add" | "del" | "same" };
}) {
  const [dims, setDims] = useState<Dimensions | null>(null);

  useEffect(() => {
    setDims(null);
  }, [blob.dataURL]);

  return (
    <div className="image-diff-card">
      <div className="image-diff-card-header">
        <span className={`image-diff-badge image-diff-badge-${badgeKind}`}>{badge}</span>
        <div className="image-diff-meta">
          {dims && (
            <span className="image-diff-meta-item">
              {dims.width} × {dims.height}
            </span>
          )}
          <span className="image-diff-meta-item">{formatBytes(blob.byteSize)}</span>
          {metaExtra && (
            <span className={`image-diff-delta image-diff-delta-${metaExtra.kind}`}>
              {metaExtra.label}
            </span>
          )}
        </div>
      </div>
      <div className="image-diff-stage image-checkerboard">
        <img
          src={blob.dataURL}
          alt={alt}
          className="image-diff-img"
          draggable={false}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setDims({ width: img.naturalWidth, height: img.naturalHeight });
            }
          }}
        />
      </div>
    </div>
  );
}

function SwipeCompare({
  oldBlob,
  newBlob,
  filePath,
}: {
  oldBlob: ImageBlob;
  newBlob: ImageBlob;
  filePath: string;
}) {
  const [position, setPosition] = useState(50);
  const [dragging, setDragging] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);

  const updateFromClientX = useCallback((clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setPosition(Math.max(0, Math.min(100, pct)));
  }, []);

  const delta = formatByteDelta(oldBlob.byteSize, newBlob.byteSize);

  return (
    <div className="image-diff-compare-wrap">
      <div className="image-diff-compare-meta">
        <span className="image-diff-badge image-diff-badge-del">
          Before · {formatBytes(oldBlob.byteSize)}
        </span>
        <span className={`image-diff-delta image-diff-delta-${delta.kind}`}>
          {delta.label}
        </span>
        <span className="image-diff-badge image-diff-badge-add">
          After · {formatBytes(newBlob.byteSize)}
        </span>
      </div>

      <div
        ref={stageRef}
        className={`image-swipe-stage image-checkerboard${dragging ? " dragging" : ""}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          updateFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          updateFromClientX(e.clientX);
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          setDragging(false);
        }}
        onPointerCancel={() => setDragging(false)}
      >
        {/* Base layer: After (right side visible) */}
        <img
          src={newBlob.dataURL}
          alt={`${filePath} (After)`}
          className="image-overlay-img"
          draggable={false}
        />

        {/* Clipped layer: Before (left side visible up to position%) */}
        <div
          className="image-swipe-before-layer"
          style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
        >
          <img
            src={oldBlob.dataURL}
            alt={`${filePath} (Before)`}
            className="image-overlay-img"
            draggable={false}
          />
        </div>

        <div className="image-swipe-divider" style={{ left: `${position}%` }}>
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
          onChange={(e) => setPosition(Number(e.target.value))}
        />
        <span className="image-slider-label">After</span>
      </div>
    </div>
  );
}

function OnionSkinCompare({
  oldBlob,
  newBlob,
  filePath,
}: {
  oldBlob: ImageBlob;
  newBlob: ImageBlob;
  filePath: string;
}) {
  const [opacity, setOpacity] = useState(50);
  const delta = formatByteDelta(oldBlob.byteSize, newBlob.byteSize);

  return (
    <div className="image-diff-compare-wrap">
      <div className="image-diff-compare-meta">
        <span className="image-diff-badge image-diff-badge-del">
          Before · {formatBytes(oldBlob.byteSize)}
        </span>
        <span className={`image-diff-delta image-diff-delta-${delta.kind}`}>
          {delta.label}
        </span>
        <span className="image-diff-badge image-diff-badge-add">
          After · {formatBytes(newBlob.byteSize)}
        </span>
      </div>

      <div className="image-onion-stage image-checkerboard">
        <img
          src={oldBlob.dataURL}
          alt={`${filePath} (Before)`}
          className="image-overlay-img"
          draggable={false}
        />
        <img
          src={newBlob.dataURL}
          alt={`${filePath} (After)`}
          className="image-overlay-img image-onion-top"
          style={{ opacity: opacity / 100 }}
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
          onChange={(e) => setOpacity(Number(e.target.value))}
        />
        <span className="image-slider-label">After ({opacity}%)</span>
      </div>
    </div>
  );
}

export function ImageDiffView({
  imageDiff,
  filePath,
  mode,
  onForceLoad,
}: ImageDiffViewProps) {
  if (imageDiff.tooLarge) {
    const limitLabel = imageDiff.maxBytes ? formatBytes(imageDiff.maxBytes) : "10 MB";
    return (
      <div className="center-state">
        <FileWarning size={28} color="var(--warning-fg)" />
        <h3 className="center-state-title">Large image hidden</h3>
        <p className="center-state-desc">
          Image exceeds the {limitLabel} automatic preview limit.
        </p>
        <button type="button" className="btn" onClick={onForceLoad}>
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
        <p className="center-state-desc">Could not load preview data for this image.</p>
      </div>
    );
  }

  if (oldBlob && newBlob) {
    if (mode === "swipe") {
      return (
        <div className="image-diff-scroll">
          <SwipeCompare oldBlob={oldBlob} newBlob={newBlob} filePath={filePath} />
        </div>
      );
    }
    if (mode === "onion") {
      return (
        <div className="image-diff-scroll">
          <OnionSkinCompare oldBlob={oldBlob} newBlob={newBlob} filePath={filePath} />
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
          <ImageCard blob={newBlob} badge="Added" badgeKind="add" alt={filePath} />
        </div>
      </div>
    );
  }

  return (
    <div className="image-diff-scroll">
      <div className="image-diff-single">
        <ImageCard blob={oldBlob!} badge="Deleted" badgeKind="del" alt={filePath} />
      </div>
    </div>
  );
}
