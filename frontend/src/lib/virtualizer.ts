import {
  Virtualizer,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type PartialKeys,
  type VirtualItem,
  type VirtualizerOptions,
} from "@tanstack/virtual-core";
import { computed, signal, type Context, type ReadonlySignal } from "underreact";

export type UnderreactVirtualizerOptions<
  TScrollElement extends Element,
  TItemElement extends Element,
> = PartialKeys<
  VirtualizerOptions<TScrollElement, TItemElement>,
  "observeElementRect" | "observeElementOffset" | "scrollToFn"
>;

export interface ReactiveVirtualizer<
  TScrollElement extends Element,
  TItemElement extends Element,
> {
  readonly instance: Virtualizer<TScrollElement, TItemElement>;
  readonly virtualItems: ReadonlySignal<VirtualItem[]>;
  readonly totalSize: ReadonlySignal<number>;
  readonly measureElement: (node: TItemElement | null | undefined) => void;
  readonly bindMeasureElement: (
    node: TItemElement | null | undefined,
    itemCtx: Context,
  ) => void;
  scrollToIndex: Virtualizer<TScrollElement, TItemElement>["scrollToIndex"];
  resetScroll: () => void;
  measure: () => void;
}

export function createVirtualizer<
  TScrollElement extends Element,
  TItemElement extends Element = Element,
>(
  getOptions: () => UnderreactVirtualizerOptions<TScrollElement, TItemElement>,
  ctx: Context,
): ReactiveVirtualizer<TScrollElement, TItemElement> {
  const version = signal(0);
  const bump = () => version.update((v) => v + 1);

  const resolveOptions = (
    opts: UnderreactVirtualizerOptions<TScrollElement, TItemElement>,
  ): VirtualizerOptions<TScrollElement, TItemElement> => ({
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    ...opts,
    onChange: (inst, sync) => {
      bump();
      opts.onChange?.(inst, sync);
    },
  });

  const initialOpts = resolveOptions(getOptions());
  const instance = new Virtualizer<TScrollElement, TItemElement>(initialOpts);

  let currentScrollEl: TScrollElement | null = null;
  let unmountScroll: (() => void) | null = null;
  let mountEpoch = 0;
  let disposed = false;
  let cleanupScheduled = false;

  const scheduleMeasureCleanup = () => {
    if (cleanupScheduled || disposed) return;
    cleanupScheduled = true;
    queueMicrotask(() => {
      cleanupScheduled = false;
      if (disposed) return;
      instance.measureElement(null);
    });
  };

  const attachScrollElement = () => {
    if (unmountScroll) {
      unmountScroll();
      unmountScroll = null;
    }
    unmountScroll = instance._didMount();
    instance._willUpdate();
    bump();
  };

  const syncMount = (el: TScrollElement | null) => {
    if (el === currentScrollEl) return;
    const epoch = ++mountEpoch;
    if (unmountScroll) {
      unmountScroll();
      unmountScroll = null;
    }
    currentScrollEl = el;
    if (el) {
      attachScrollElement();
      // Underreact fires element refs before inserting the node into the live DOM.
      // Re-sync once connected so observeElementRect reads the real viewport rect
      // instead of staying stuck at 0x0 on initial mount.
      if (!el.isConnected) {
        queueMicrotask(() => {
          if (disposed || epoch !== mountEpoch || currentScrollEl !== el || !el.isConnected) {
            return;
          }
          attachScrollElement();
        });
      }
    }
  };

  ctx.watch(
    () => {
      const opts = getOptions();
      const scrollEl = opts.getScrollElement();
      return { opts, scrollEl };
    },
    ({ opts, scrollEl }) => {
      instance.setOptions(resolveOptions(opts));
      syncMount(scrollEl);
      instance._willUpdate();
      bump();
    },
    { immediate: true },
  );

  ctx.onMount(() => {
    const el = instance.options.getScrollElement();
    syncMount(el);
  });

  ctx.defer(() => {
    disposed = true;
    mountEpoch++;
    if (unmountScroll) {
      unmountScroll();
      unmountScroll = null;
    }
    currentScrollEl = null;
    instance.measureElement(null);
  });

  const virtualItems = computed(() => {
    version.get();
    return instance.getVirtualItems();
  });

  const totalSize = computed(() => {
    version.get();
    return instance.getTotalSize();
  });

  return {
    instance,
    virtualItems,
    totalSize,
    measureElement: (node) => instance.measureElement(node ?? null),
    bindMeasureElement: (node, itemCtx) => {
      if (!node) return;
      itemCtx.onMount(() => {
        if (!disposed) {
          instance.measureElement(node);
        }
      });
      itemCtx.defer(scheduleMeasureCleanup);
    },
    scrollToIndex: (index, options) => instance.scrollToIndex(index, options),
    resetScroll: () => {
      instance.scrollOffset = 0;
      instance.scrollDirection = null;
      if (currentScrollEl) {
        currentScrollEl.scrollTop = 0;
        currentScrollEl.scrollLeft = 0;
      }
      instance.scrollToOffset(0);
      bump();
    },
    measure: () => {
      instance.measure();
      bump();
    },
  };
}
