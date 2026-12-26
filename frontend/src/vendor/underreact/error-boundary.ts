import {
  flushContextMounts,
  setContextErrorHandler,
  type Context,
} from "./context";
import {
  insertNodesBefore,
  isInSvgContext,
  materializeChild,
  removeNodes,
  SVG_NS,
  type ChildValue,
} from "./dom";
import { batch, effect, signal, untrack } from "./signal";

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

  const initialIsSvg = isInSvgContext();
  const attempt = signal(0);
  const caughtError = signal<Error | null>(null);
  let currentNodes: Node[] = [];
  let currentCtx: Context | null = null;
  let initialized = false;

  const reset = (): void => {
    batch(() => {
      caughtError.set(null);
      attempt.update((n) => n + 1);
    });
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
    const asyncErr = caughtError.get();

    untrack(() => disposeCurrent());

    const parent = initialized ? anchor.parentNode : fragment;
    const isSvg =
      parent instanceof Element ? parent.namespaceURI === SVG_NS : initialIsSvg;

    if (asyncErr !== null) {
      const fbCtx = ctx.derive();
      currentCtx = fbCtx;
      currentNodes = untrack(() =>
        materializeChild(props.fallback(asyncErr, reset), fbCtx, isSvg),
      );
    } else {
      const tryCtx = ctx.derive();
      setContextErrorHandler(tryCtx, (thrown) => {
        const err = thrown instanceof Error ? thrown : new Error(String(thrown));
        // Ignore if this tryCtx is already stale/disposed.
        if (currentCtx !== tryCtx) {
          return false;
        }
        caughtError.set(err);
        return true;
      });

      try {
        const nodes = untrack(() =>
          materializeChild(props.children, tryCtx, isSvg),
        );
        currentCtx = tryCtx;
        currentNodes = nodes;
      } catch (thrown) {
        // Immediately dispose partially initialized subtree to prevent leaks.
        untrack(() => tryCtx.dispose());
        const err = thrown instanceof Error ? thrown : new Error(String(thrown));
        const fbCtx = ctx.derive();
        currentCtx = fbCtx;
        currentNodes = untrack(() =>
          materializeChild(props.fallback(err, reset), fbCtx, isSvg),
        );
      }
    }

    if (parent !== null && currentNodes.length > 0) {
      insertNodesBefore(parent, currentNodes, anchor);
    }
    if (initialized && currentCtx !== null) {
      untrack(() => flushContextMounts(currentCtx!));
    }
  });

  initialized = true;

  ctx.defer(() => {
    disposeEffect();
    disposeCurrent();
    if (anchor.parentNode !== null) {
      anchor.parentNode.removeChild(anchor);
    }
  });

  return fragment;
}
