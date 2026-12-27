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

  const syncMount = (el: TScrollElement | null) => {
    if (el === currentScrollEl) return;
    if (unmountScroll) {
      unmountScroll();
      unmountScroll = null;
    }
    currentScrollEl = el;
    if (el) {
      unmountScroll = instance._didMount();
      instance._willUpdate();
      bump();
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
    if (unmountScroll) {
      unmountScroll();
      unmountScroll = null;
    }
    currentScrollEl = null;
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
