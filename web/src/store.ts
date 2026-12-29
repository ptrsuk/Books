import { useSyncExternalStore } from "react";

/** A tiny observable value, readable from React with `useStore`. */
export class Store<T> {
  private listeners = new Set<() => void>();

  constructor(private value: T) {}

  get = (): T => this.value;

  set = (next: T | ((previous: T) => T)): void => {
    const value = typeof next === "function" ? (next as (previous: T) => T)(this.value) : next;
    if (Object.is(value, this.value)) return;
    this.value = value;
    for (const listener of [...this.listeners]) listener();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get);
}

/** A store whose value survives reloads, kept as JSON in localStorage. */
export function persistentStore<T>(key: string, initial: T, upgrade?: (saved: unknown) => unknown): Store<T> {
  let value = initial;
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const found = JSON.parse(raw);
      const saved = upgrade && isPlainObject(found) ? upgrade(found) : found;
      // Keep new fields' defaults when an older version saved fewer of them.
      value =
        isPlainObject(initial) && isPlainObject(saved) ? ({ ...initial, ...saved } as T) : (saved as T);
    }
  } catch {
    // Unreadable or blocked storage: start from the defaults.
  }
  const store = new Store<T>(value);
  store.subscribe(() => {
    try {
      localStorage.setItem(key, JSON.stringify(store.get()));
    } catch {
      // Storage full or blocked: the value still lives for this visit.
    }
  });
  return store;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
