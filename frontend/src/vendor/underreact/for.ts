import { flushContextMounts, type Context } from "./context";
import {
  materializeChild,
  removeNodes,
  SVG_NS,
  type ChildValue,
  type JSXElement,
} from "./dom";
import {
  effect,
  isSignal,
  signal,
  untrack,
  type ReadonlySignal,
  type Signal,
} from "./signal";

export interface ForProps<T> {
  each: ReadonlySignal<readonly T[]> | (() => readonly T[]);
  key: (item: T, index: number) => string | number;
  children: (item: ReadonlySignal<T>, itemCtx: Context) => ChildValue;
}

interface KeyedEntry<T> {
  ctx: Context;
  item: Signal<T>;
  nodes: Node[];
}

export function For<T>(props: ForProps<T>, ctx: Context): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const anchor = document.createComment("for");
  fragment.appendChild(anchor);

  const entries = new Map<string | number, KeyedEntry<T>>();
  let orderedKeys: Array<string | number> = [];
  let initialized = false;

  const each = props.each;
  const getItems = isSignal(each) ? () => each.get() : each;

  const disposeEffect = effect(() => {
    const items = getItems() ?? [];
    const nextKeys: Array<string | number> = [];
    const nextKeySet = new Set<string | number>();

    for (let i = 0; i < items.length; i += 1) {
      const k = props.key(items[i], i);
      nextKeys.push(k);
      nextKeySet.add(k);
    }

    // 1. Dispose and remove entries whose keys are no longer present.
    for (let i = 0; i < orderedKeys.length; i += 1) {
      const oldKey = orderedKeys[i];
      if (!nextKeySet.has(oldKey)) {
        const oldEntry = entries.get(oldKey);
        if (oldEntry !== undefined) {
          oldEntry.ctx.dispose();
          removeNodes(oldEntry.nodes);
          entries.delete(oldKey);
        }
      }
    }

    const parent = initialized ? anchor.parentNode : fragment;
    const isSvg =
      parent instanceof Element && parent.namespaceURI === SVG_NS;
    const newlyCreated: Context[] = [];

    // 2. Update existing item signals, create missing entries, and reorder DOM nodes.
    let cursor: Node = anchor;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const k = nextKeys[i];
      const nextItem = items[i];
      let entry = entries.get(k);
      if (entry === undefined) {
        const itemCtx = ctx.derive();
        const itemSignal = signal(nextItem);
        const nodes = untrack(() =>
          materializeChild(props.children(itemSignal, itemCtx), itemCtx, isSvg),
        );
        entry = { ctx: itemCtx, item: itemSignal, nodes };
        entries.set(k, entry);
        newlyCreated.push(itemCtx);
      } else {
        entry.item.set(nextItem);
      }

      if (parent !== null) {
        const { nodes } = entry;
        for (let j = nodes.length - 1; j >= 0; j -= 1) {
          const node = nodes[j];
          if (node.nextSibling !== cursor) {
            parent.insertBefore(node, cursor);
          }
          cursor = node;
        }
      }
    }

    if (initialized && newlyCreated.length > 0) {
      untrack(() => {
        for (let i = newlyCreated.length - 1; i >= 0; i -= 1) {
          flushContextMounts(newlyCreated[i]);
        }
      });
    }

    orderedKeys = nextKeys;
  });

  initialized = true;

  ctx.defer(() => {
    disposeEffect();
    for (const entry of entries.values()) {
      entry.ctx.dispose();
      removeNodes(entry.nodes);
    }
    entries.clear();
    if (anchor.parentNode !== null) {
      anchor.parentNode.removeChild(anchor);
    }
  });

  return fragment;
}

export type { JSXElement };
