import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, signal } from "underreact";
import type { ImageDiff } from "../../bindings/gitnap/internal/git/models";
import { ImageDiffView, type ImageDiffMode } from "./ImageDiffView";

const SAMPLE_IMAGE_DIFF: ImageDiff = {
  tooLarge: false,
  maxBytes: 10 * 1024 * 1024,
  old: {
    dataURL: "data:image/png;base64,OLD",
    mimeType: "image/png",
    byteSize: 69900,
  },
  new: {
    dataURL: "data:image/png;base64,NEW",
    mimeType: "image/png",
    byteSize: 97800,
  },
};

describe("ImageDiffView (SwipeCompare)", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it("clips both Before and After on full-stage layers aligned with the divider", () => {
    const imageDiff = signal<ImageDiff>(SAMPLE_IMAGE_DIFF);
    const filePath = signal("build/windows/icon.ico");
    const mode = signal<ImageDiffMode>("swipe");

    const unmount = mount(
      container,
      <ImageDiffView
        imageDiff={imageDiff}
        filePath={filePath}
        mode={mode}
        onForceLoad={vi.fn()}
      />
    );

    const afterLayer = container.querySelector<HTMLDivElement>(
      ".image-swipe-after-layer"
    );
    const beforeLayer = container.querySelector<HTMLDivElement>(
      ".image-swipe-before-layer"
    );
    const divider = container.querySelector<HTMLDivElement>(
      ".image-swipe-divider"
    );
    const slider = container.querySelector<HTMLInputElement>(
      ".image-range-slider"
    );

    expect(afterLayer).not.toBeNull();
    expect(beforeLayer).not.toBeNull();
    expect(divider).not.toBeNull();
    expect(slider).not.toBeNull();

    // Clip paths must live on the full-stage layer wrappers, not directly on <img>
    const afterImg = afterLayer!.querySelector("img")!;
    const beforeImg = beforeLayer!.querySelector("img")!;
    expect(afterImg.style.clipPath).toBe("");
    expect(beforeImg.style.clipPath).toBe("");

    expect(beforeLayer!.style.clipPath).toBe("inset(0 0 0 50%)");
    expect(afterLayer!.style.clipPath).toBe("inset(0 50% 0 0)");
    expect(divider!.style.left).toBe("50%");

    // Move slider to 32.5% and verify all three stay in sync
    slider!.value = "32.5";
    slider!.dispatchEvent(new Event("input", { bubbles: true }));

    expect(beforeLayer!.style.clipPath).toBe("inset(0 0 0 32.5%)");
    expect(afterLayer!.style.clipPath).toBe("inset(0 67.5% 0 0)");
    expect(divider!.style.left).toBe("32.5%");

    // 0% (Before end) shows 100% Before and 0% After
    slider!.value = "0";
    slider!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(beforeLayer!.style.clipPath).toBe("inset(0 0 0 0%)");
    expect(afterLayer!.style.clipPath).toBe("inset(0 100% 0 0)");

    // 100% (After end) shows 0% Before and 100% After
    slider!.value = "100";
    slider!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(beforeLayer!.style.clipPath).toBe("inset(0 0 0 100%)");
    expect(afterLayer!.style.clipPath).toBe("inset(0 0% 0 0)");

    unmount();
  });
});
