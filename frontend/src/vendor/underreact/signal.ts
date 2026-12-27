export interface ReadonlySignal<T> {
  readonly __isSignal: true;
  get(): T;
  peek(): T;
}

export interface Signal<T> extends ReadonlySignal<T> {
  set(next: T): void;
  update(fn: (prev: T) => T): void;
}

export type MaybeReactive<T> = T | ReadonlySignal<T> | (() => T);

type NodeState = "clean" | "check" | "dirty";

interface SourceNode {
  version: number;
  readonly observers: Set<ObserverNode>;
  refresh(): void;
  addObserver(observer: ObserverNode): void;
  removeObserver(observer: ObserverNode): void;
}

interface ObserverNode {
  state: NodeState;
  readonly sources: Map<SourceNode, number>;
  notify(nextState: "check" | "dirty"): void;
}

let activeObserver: ObserverNode | null = null;
let batchDepth = 0;
let isFlushing = false;
let globalVersion = 0;
const pendingEffects = new Set<EffectNode>();
const MAX_EFFECT_RUNS = 100;

export function isSignal(value: unknown): value is ReadonlySignal<unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as { __isSignal?: unknown }).__isSignal === true
  );
}

export function read<T>(value: MaybeReactive<T>): T {
  if (isSignal(value)) {
    return value.get();
  }
  if (typeof value === "function") {
    return (value as () => T)();
  }
  return value;
}

export function untrack<T>(fn: () => T): T {
  const prev = activeObserver;
  activeObserver = null;
  try {
    return fn();
  } finally {
    activeObserver = prev;
  }
}

function trackSource(source: SourceNode): void {
  if (activeObserver !== null) {
    activeObserver.sources.set(source, source.version);
  }
}

function hasSourceChanged(observer: ObserverNode): boolean {
  for (const [source, seenVersion] of observer.sources) {
    source.refresh();
    if (source.version !== seenVersion) {
      return true;
    }
  }
  return false;
}

function flushPendingEffects(): void {
  if (batchDepth > 0 || isFlushing) {
    return;
  }
  isFlushing = true;
  const runCounts = new Map<EffectNode, number>();
  let firstError: unknown = undefined;
  let hasError = false;
  try {
    while (pendingEffects.size > 0) {
      const batchToRun = Array.from(pendingEffects);
      pendingEffects.clear();
      for (const eff of batchToRun) {
        let ran = false;
        try {
          ran = eff.runIfNeeded();
        } catch (err) {
          if (!hasError) {
            hasError = true;
            firstError = err;
          }
          continue;
        }
        if (ran) {
          const count = (runCounts.get(eff) ?? 0) + 1;
          if (count > MAX_EFFECT_RUNS) {
            for (const pending of pendingEffects) {
              pending.state = "clean";
            }
            pendingEffects.clear();
            throw new Error("underreact: infinite reactive update cycle detected");
          }
          runCounts.set(eff, count);
        }
      }
    }
  } finally {
    isFlushing = false;
  }
  if (hasError) {
    throw firstError;
  }
}

export function batch(fn: () => void): void {
  batchDepth += 1;
  try {
    fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0) {
      flushPendingEffects();
    }
  }
}

class SignalNode<T> implements Signal<T>, SourceNode {
  readonly __isSignal = true as const;
  private value: T;
  version = 0;
  readonly observers = new Set<ObserverNode>();

  constructor(initial: T) {
    this.value = initial;
  }

  get(): T {
    trackSource(this);
    return this.value;
  }

  peek(): T {
    return this.value;
  }

  set(next: T): void {
    if (Object.is(this.value, next)) {
      return;
    }
    this.value = next;
    this.version += 1;
    globalVersion += 1;
    for (const observer of Array.from(this.observers)) {
      observer.notify("dirty");
    }
    flushPendingEffects();
  }

  update(fn: (prev: T) => T): void {
    this.set(fn(this.value));
  }

  refresh(): void {
    // Base signals are always up to date.
  }

  addObserver(observer: ObserverNode): void {
    this.observers.add(observer);
  }

  removeObserver(observer: ObserverNode): void {
    this.observers.delete(observer);
  }
}

class ComputedNode<T> implements ReadonlySignal<T>, SourceNode, ObserverNode {
  readonly __isSignal = true as const;
  private readonly fn: () => T;
  private value!: T;
  private hasValue = false;
  private hasError = false;
  private errorValue: unknown = undefined;
  private watched = false;
  private computing = false;
  private verifiedVersion = -1;

  version = 0;
  state: NodeState = "dirty";
  readonly sources = new Map<SourceNode, number>();
  readonly observers = new Set<ObserverNode>();

  constructor(fn: () => T) {
    this.fn = fn;
  }

  get(): T {
    if (this.computing) {
      throw new Error("underreact: cyclic computed dependency detected");
    }
    this.refresh();
    trackSource(this);
    if (this.hasError) {
      throw this.errorValue;
    }
    return this.value;
  }

  peek(): T {
    if (this.computing) {
      throw new Error("underreact: cyclic computed dependency detected");
    }
    this.refresh();
    if (this.hasError) {
      throw this.errorValue;
    }
    return this.value;
  }

  addObserver(observer: ObserverNode): void {
    const wasEmpty = this.observers.size === 0;
    this.observers.add(observer);
    if (wasEmpty) {
      this.watched = true;
      for (const source of this.sources.keys()) {
        source.addObserver(this);
      }
    }
  }

  removeObserver(observer: ObserverNode): void {
    this.observers.delete(observer);
    if (this.observers.size === 0 && this.watched) {
      this.watched = false;
      this.verifiedVersion = -1;
      for (const source of this.sources.keys()) {
        source.removeObserver(this);
      }
      if (this.state === "clean") {
        this.state = "check";
      }
    }
  }

  notify(nextState: "check" | "dirty"): void {
    if (this.state === "dirty") {
      return;
    }
    if (this.state === "check" && nextState === "check") {
      return;
    }
    this.state = nextState;
    this.verifiedVersion = -1;
    for (const observer of Array.from(this.observers)) {
      observer.notify("check");
    }
  }

  refresh(): void {
    if (this.computing) {
      throw new Error("underreact: cyclic computed dependency detected");
    }
    if (this.watched && this.state === "clean") {
      return;
    }
    if (
      !this.watched &&
      (this.hasValue || this.hasError) &&
      this.verifiedVersion === globalVersion
    ) {
      return;
    }
    if ((this.hasValue || this.hasError) && (!this.watched || this.state === "check")) {
      const checkEpoch = globalVersion;
      this.computing = true;
      let changed: boolean;
      try {
        changed = hasSourceChanged(this);
      } finally {
        this.computing = false;
      }
      if (!changed) {
        this.state = "clean";
        if (checkEpoch === globalVersion) {
          this.verifiedVersion = checkEpoch;
        }
        return;
      }
    }
    this.recompute();
  }

  private recompute(): void {
    const startEpoch = globalVersion;
    const prevSources = new Set(this.sources.keys());
    this.sources.clear();

    const prevObserver = activeObserver;
    activeObserver = this;
    this.computing = true;
    let nextValue!: T;
    let threw = false;
    let thrownErr: unknown = undefined;
    try {
      nextValue = this.fn();
    } catch (err) {
      threw = true;
      thrownErr = err;
    } finally {
      this.computing = false;
      activeObserver = prevObserver;
      if (this.watched) {
        for (const source of this.sources.keys()) {
          if (!prevSources.has(source)) {
            source.addObserver(this);
          }
        }
        for (const oldSource of prevSources) {
          if (!this.sources.has(oldSource)) {
            oldSource.removeObserver(this);
          }
        }
      }
    }

    if (threw) {
      this.hasValue = false;
      this.hasError = true;
      this.errorValue = thrownErr;
      this.version += 1;
      this.state = "clean";
      this.verifiedVersion = startEpoch === globalVersion ? startEpoch : -1;
      return;
    }

    if (this.hasError || !this.hasValue || !Object.is(this.value, nextValue)) {
      this.value = nextValue;
      this.hasValue = true;
      this.hasError = false;
      this.errorValue = undefined;
      this.version += 1;
    }
    this.state = "clean";
    this.verifiedVersion = startEpoch === globalVersion ? startEpoch : -1;
  }
}

class EffectNode implements ObserverNode {
  private readonly fn: () => void;
  private readonly onError?: (err: unknown) => boolean;
  private disposed = false;
  state: NodeState = "dirty";
  readonly sources = new Map<SourceNode, number>();

  constructor(fn: () => void, onError?: (err: unknown) => boolean) {
    this.fn = fn;
    this.onError = onError;
  }

  notify(nextState: "check" | "dirty"): void {
    if (this.disposed) {
      return;
    }
    if (this.state === "dirty") {
      return;
    }
    if (this.state === "check" && nextState === "check") {
      return;
    }
    this.state = nextState;
    pendingEffects.add(this);
  }

  runIfNeeded(): boolean {
    if (this.disposed || this.state === "clean") {
      return false;
    }
    if (this.state === "check") {
      let changed: boolean;
      try {
        changed = hasSourceChanged(this);
      } catch (err) {
        this.state = "clean";
        if (this.onError && this.onError(err)) {
          return true;
        }
        throw err;
      }
      if (!changed) {
        this.state = "clean";
        return false;
      }
    }
    this.run();
    return true;
  }

  run(): void {
    if (this.disposed) {
      return;
    }
    const prevSources = new Set(this.sources.keys());
    this.sources.clear();
    // Mark clean before execution so re-entrant writes to our own dependencies
    // can transition state back to dirty/check and schedule another run.
    this.state = "clean";

    const prevObserver = activeObserver;
    activeObserver = this;
    let threw = false;
    let thrownErr: unknown = undefined;
    let needsRerun = false;
    try {
      this.fn();
    } catch (err) {
      threw = true;
      thrownErr = err;
    } finally {
      activeObserver = prevObserver;
      if (this.disposed) {
        for (const oldSource of prevSources) {
          oldSource.removeObserver(this);
        }
        this.sources.clear();
      } else {
        for (const [source, seenVersion] of this.sources) {
          if (!prevSources.has(source)) {
            source.addObserver(this);
          }
          if (source.version !== seenVersion) {
            needsRerun = true;
          }
        }
        for (const oldSource of prevSources) {
          if (!this.sources.has(oldSource)) {
            oldSource.removeObserver(this);
          }
        }
      }
    }

    if (threw) {
      if (this.onError && this.onError(thrownErr)) {
        return;
      }
      throw thrownErr;
    }

    if (needsRerun && !this.disposed) {
      this.notify("dirty");
      flushPendingEffects();
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.state = "clean";
    pendingEffects.delete(this);
    for (const source of this.sources.keys()) {
      source.removeObserver(this);
    }
    this.sources.clear();
  }
}

export function signal<T>(initial: T): Signal<T> {
  return new SignalNode(initial);
}

export function computed<T>(fn: () => T): ReadonlySignal<T> {
  return new ComputedNode(fn);
}

/**
 * Internal reactive effect primitive used by `Context.watch` and DOM bindings.
 * Not part of the public API; user code must bind effects through `ctx.watch`.
 */
export function effect(
  fn: () => void,
  onError?: (err: unknown) => boolean,
): () => void {
  const node = new EffectNode(fn, onError);
  try {
    node.run();
  } catch (err) {
    node.dispose();
    throw err;
  }
  return () => node.dispose();
}
