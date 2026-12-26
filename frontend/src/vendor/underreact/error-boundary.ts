import { flushContextMounts, type Context } from "./context";
import {
  insertNodesBefore,
  materializeChild,
  removeNodes,
  SVG_NS,
  type ChildValue,
} from "./dom";
import { effect, signal, untrack } from "./signal";

export interface ErrorBoundaryProps {
  fallback: (err: Error, reset: () => void) => ChildValue;
  children: ChildValue;
}

export function ErrorBoundary(
  props: ErrorBoundaryProps,
  ctx: Context,
): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const anchor = document.createComment("error-boundary");
  fragment.appendChild(anchor);

  const attempt = signal(0);
  let currentNodes: Node[] = [];
  let currentCtx: Context | null = null;
  let initialized = false;

  const reset = (): void => {
    attempt.update((n) => n + 1);
  };

  const disposeCurrent = (): void => {
    if (currentCtx !== null) {
      currentCtx.dispose();
      currentCtx = null;
    }
    removeNodes(currentNodes);
    currentNodes = [];
  };

  const disposeEffect = effect(() => {
    attempt.get();
    disposeCurrent();

    const parent = initialized ? anchor.parentNode : fragment;
    const isSvg = parent instanceof Element && parent.namespaceURI === SVG_NS;

    const tryCtx = ctx.derive();
    try {
      const nodes = untrack(() => materializeChild(props.children, tryCtx, isSvg));
      currentCtx = tryCtx;
      currentNodes = nodes;
    } catch (thrown) {
      // Immediately dispose partially initialized subtree to prevent leaks.
      tryCtx.dispose();
      const err = thrown instanceof Error ? thrown : new Error(String(thrown));
      const fbCtx = ctx.derive();
      currentCtx = fbCtx;
      currentNodes = untrack(() =>
        materializeChild(props.fallback(err, reset), fbCtx, isSvg),
      );
    }

    if (parent !== null && currentNodes.length > 0) {
      insertNodesBefore(parent, currentNodes, anchor);
    }
    if (initialized && currentCtx !== null) {
      flushContextMounts(currentCtx);
    }
  });

  initialized = true;

  ctx.defer(() => {
    disposeEffect();
    disposeCurrent();
  });

  return fragment;
}
