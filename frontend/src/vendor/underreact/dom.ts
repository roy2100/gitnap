import { createRootContext, flushContextMounts, type Context } from "./context";
import { effect, isSignal, untrack, type ReadonlySignal } from "./signal";

export const SVG_NS = "http://www.w3.org/2000/svg";
export const ELEMENT_SYMBOL = Symbol.for("underreact.element");
export const FRAGMENT_SYMBOL = Symbol.for("underreact.fragment");

export type Component<P = Record<string, never>> = (
  props: P,
  ctx: Context,
) => JSXElement | Node | DocumentFragment | null | undefined;

export interface JSXElement {
  readonly $$typeof: typeof ELEMENT_SYMBOL;
  readonly type: string | typeof FRAGMENT_SYMBOL | Component<any>;
  readonly props: Record<string, unknown>;
}

export type ChildValue =
  | JSXElement
  | Node
  | DocumentFragment
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlySignal<unknown>
  | (() => ChildValue)
  | ChildValue[];

export function isJSXElement(value: unknown): value is JSXElement {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as { $$typeof?: unknown }).$$typeof === ELEMENT_SYMBOL
  );
}

const BOOLEAN_ATTRS = new Set([
  "disabled",
  "checked",
  "readonly",
  "readOnly",
  "hidden",
  "selected",
  "multiple",
  "open",
  "required",
  "autofocus",
  "autoFocus",
  "novalidate",
  "noValidate",
  "controls",
  "loop",
  "muted",
  "playsinline",
]);

const ENUMERATED_BOOL_ATTRS = new Set([
  "draggable",
  "spellcheck",
  "contenteditable",
  "contentEditable",
]);

function clearStyleProp(htmlEl: HTMLElement, prop: string): void {
  if (prop.startsWith("--")) {
    htmlEl.style.removeProperty(prop);
  } else {
    (htmlEl.style as unknown as Record<string, string>)[prop] = "";
  }
}

function applyStyle(el: Element, value: unknown, prevKeys?: Set<string>): void {
  const htmlEl = el as HTMLElement;
  if (value == null || value === false) {
    if (prevKeys) {
      prevKeys.clear();
    }
    el.removeAttribute("style");
    return;
  }
  if (typeof value === "string") {
    if (prevKeys) {
      prevKeys.clear();
    }
    el.setAttribute("style", value);
    return;
  }
  if (typeof value === "object") {
    const styleObj = value as Record<string, string | number | null | undefined>;
    const nextKeys = new Set<string>();
    for (const [prop, val] of Object.entries(styleObj)) {
      if (val == null) {
        clearStyleProp(htmlEl, prop);
      } else {
        nextKeys.add(prop);
        if (prop.startsWith("--")) {
          htmlEl.style.setProperty(prop, String(val));
        } else {
          (htmlEl.style as unknown as Record<string, string>)[prop] = String(val);
        }
      }
    }
    if (prevKeys) {
      for (const oldProp of prevKeys) {
        if (!nextKeys.has(oldProp)) {
          clearStyleProp(htmlEl, oldProp);
        }
      }
      prevKeys.clear();
      for (const k of nextKeys) {
        prevKeys.add(k);
      }
    }
  }
}

function applyProp(
  el: Element,
  key: string,
  value: unknown,
  isSvg: boolean,
  prevStyleKeys?: Set<string>,
): void {
  if (key === "class" || key === "className") {
    const classStr = value == null || value === false ? "" : String(value);
    if (isSvg) {
      if (classStr) {
        el.setAttribute("class", classStr);
      } else {
        el.removeAttribute("class");
      }
    } else {
      (el as HTMLElement).className = classStr;
    }
    return;
  }

  if (key === "style") {
    applyStyle(el, value, prevStyleKeys);
    return;
  }

  if (key === "innerHTML") {
    const html = value == null ? "" : String(value);
    if (el.innerHTML !== html) {
      el.innerHTML = html;
    }
    return;
  }

  // Cursor-safe controlled input / textarea / select value binding
  if (
    !isSvg &&
    key === "value" &&
    (el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement)
  ) {
    const nextVal = value == null ? "" : String(value);
    if (el.value !== nextVal) {
      el.value = nextVal;
    }
    return;
  }

  if (!isSvg && key === "checked" && el instanceof HTMLInputElement) {
    const nextChecked = Boolean(value);
    if (el.checked !== nextChecked) {
      el.checked = nextChecked;
    }
    return;
  }

  if (BOOLEAN_ATTRS.has(key)) {
    const attrName = key.toLowerCase();
    const truthy = Boolean(value);
    if (truthy) {
      el.setAttribute(attrName, "");
    } else {
      el.removeAttribute(attrName);
    }
    if (!isSvg && key in el) {
      (el as unknown as Record<string, unknown>)[key] = truthy;
    }
    return;
  }

  const attrName = !isSvg && key === "htmlFor" ? "for" : key;

  if (
    typeof value === "boolean" &&
    (attrName.startsWith("aria-") || ENUMERATED_BOOL_ATTRS.has(key))
  ) {
    el.setAttribute(attrName.toLowerCase(), value ? "true" : "false");
    return;
  }

  if (value == null || value === false) {
    el.removeAttribute(attrName);
    return;
  }

  if (value === true) {
    el.setAttribute(attrName, "");
    return;
  }

  el.setAttribute(attrName, String(value));
}

function bindProps(
  el: Element,
  props: Record<string, unknown>,
  ctx: Context,
  isSvg: boolean,
): void {
  let refCallback: ((node: Element) => void) | null = null;

  for (const [key, rawValue] of Object.entries(props)) {
    if (key === "children" || key === "key") {
      continue;
    }
    if (key === "ref") {
      if (typeof rawValue === "function") {
        refCallback = rawValue as (node: Element) => void;
      }
      continue;
    }
    if (key.startsWith("on") && key.length > 2 && typeof rawValue === "function") {
      const eventName = key.slice(2).toLowerCase();
      const listener = rawValue as EventListener;
      el.addEventListener(eventName, listener);
      ctx.defer(() => {
        el.removeEventListener(eventName, listener);
      });
      continue;
    }

    if (isSignal(rawValue)) {
      const prevStyleKeys = key === "style" ? new Set<string>() : undefined;
      const dispose = effect(() => {
        applyProp(el, key, rawValue.get(), isSvg, prevStyleKeys);
      });
      ctx.defer(dispose);
      continue;
    }

    if (typeof rawValue === "function") {
      const getter = rawValue as () => unknown;
      const prevStyleKeys = key === "style" ? new Set<string>() : undefined;
      const dispose = effect(() => {
        applyProp(el, key, getter(), isSvg, prevStyleKeys);
      });
      ctx.defer(dispose);
      continue;
    }

    applyProp(el, key, rawValue, isSvg);
  }

  if (refCallback !== null) {
    refCallback(el);
  }
}

export function removeNodes(nodes: Node[]): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node.parentNode !== null) {
      node.parentNode.removeChild(node);
    }
  }
}

export function insertNodesBefore(
  parent: Node,
  nodes: Node[],
  anchor: Node | null,
): void {
  for (let i = 0; i < nodes.length; i += 1) {
    parent.insertBefore(nodes[i], anchor);
  }
}

/**
 * Materializes any JSX child into an array of concrete DOM nodes,
 * binding all reactive updates and child component lifecycles to `ctx`.
 */
export function materializeChild(
  child: ChildValue,
  ctx: Context,
  isSvg: boolean,
): Node[] {
  if (child == null || typeof child === "boolean") {
    return [];
  }

  if (typeof child === "string" || typeof child === "number") {
    return [document.createTextNode(String(child))];
  }

  if (Array.isArray(child)) {
    const out: Node[] = [];
    for (let i = 0; i < child.length; i += 1) {
      const nested = materializeChild(child[i], ctx, isSvg);
      for (let j = 0; j < nested.length; j += 1) {
        out.push(nested[j]);
      }
    }
    return out;
  }

  if (isSignal(child)) {
    return materializeReactive(() => child.get() as ChildValue, ctx, isSvg);
  }

  if (typeof child === "function") {
    return materializeReactive(child as () => ChildValue, ctx, isSvg);
  }

  if (isJSXElement(child)) {
    return materializeElement(child, ctx, isSvg);
  }

  if (child instanceof DocumentFragment) {
    return Array.from(child.childNodes);
  }

  if (child instanceof Node) {
    return [child];
  }

  return [document.createTextNode(String(child))];
}

function materializeElement(
  element: JSXElement,
  ctx: Context,
  isSvg: boolean,
): Node[] {
  const { type, props } = element;

  if (type === FRAGMENT_SYMBOL) {
    return materializeChild(props.children as ChildValue, ctx, isSvg);
  }

  if (typeof type === "function") {
    const childCtx = ctx.derive();
    const rendered = untrack(() => type(props, childCtx));
    return materializeChild(rendered, childCtx, isSvg);
  }

  const nextIsSvg = isSvg || type === "svg";
  const el = nextIsSvg
    ? document.createElementNS(SVG_NS, type)
    : document.createElement(type);

  bindProps(el, props, ctx, nextIsSvg);

  if (props.children !== undefined) {
    const childIsSvg = type === "foreignObject" ? false : nextIsSvg;
    const childNodes = materializeChild(props.children as ChildValue, ctx, childIsSvg);
    for (let i = 0; i < childNodes.length; i += 1) {
      el.appendChild(childNodes[i]);
    }
  }

  return [el];
}

function materializeReactive(
  getter: () => ChildValue,
  ctx: Context,
  isSvg: boolean,
): Node[] {
  const anchor = document.createComment("");
  let currentNodes: Node[] = [];
  let currentBranchCtx: Context | null = null;
  let initialized = false;

  const disposeBranch = (): void => {
    if (currentBranchCtx !== null) {
      currentBranchCtx.dispose();
      currentBranchCtx = null;
    }
  };

  const disposeEffect = effect(() => {
    const value = getter();

    // Fast path: in-place text update when previous and next values are primitive text.
    if (
      currentBranchCtx === null &&
      currentNodes.length === 1 &&
      currentNodes[0].nodeType === Node.TEXT_NODE &&
      (typeof value === "string" || typeof value === "number")
    ) {
      const nextText = String(value);
      if ((currentNodes[0] as Text).data !== nextText) {
        (currentNodes[0] as Text).data = nextText;
      }
      return;
    }

    // Dispose old branch BEFORE mounting new branch.
    untrack(() => {
      disposeBranch();
      removeNodes(currentNodes);
    });
    currentNodes = [];

    if (value == null || typeof value === "boolean") {
      // Nothing to render.
    } else if (typeof value === "string" || typeof value === "number") {
      currentNodes = [document.createTextNode(String(value))];
    } else {
      const branchCtx = ctx.derive();
      currentBranchCtx = branchCtx;
      currentNodes = untrack(() => materializeChild(value, branchCtx, isSvg));
    }

    if (initialized && anchor.parentNode !== null) {
      if (currentNodes.length > 0) {
        insertNodesBefore(anchor.parentNode, currentNodes, anchor);
      }
      if (currentBranchCtx !== null) {
        untrack(() => flushContextMounts(currentBranchCtx!));
      }
    }
  });

  initialized = true;

  ctx.defer(() => {
    disposeEffect();
    disposeBranch();
    removeNodes(currentNodes);
    currentNodes = [];
    if (anchor.parentNode !== null) {
      anchor.parentNode.removeChild(anchor);
    }
  });

  return [...currentNodes, anchor];
}

export function mount(
  container: Element,
  root: Component<Record<string, never>> | JSXElement | ChildValue,
): () => void {
  const rootCtx = createRootContext();
  const isSvg = container.namespaceURI === SVG_NS;

  let nodes: Node[];
  if (typeof root === "function") {
    const appCtx = rootCtx.derive();
    const rendered = untrack(() =>
      (root as Component<Record<string, never>>)({}, appCtx),
    );
    nodes = materializeChild(rendered, appCtx, isSvg);
  } else {
    nodes = materializeChild(root as ChildValue, rootCtx, isSvg);
  }

  for (let i = 0; i < nodes.length; i += 1) {
    container.appendChild(nodes[i]);
  }
  flushContextMounts(rootCtx);

  return () => {
    rootCtx.dispose();
    removeNodes(nodes);
  };
}
