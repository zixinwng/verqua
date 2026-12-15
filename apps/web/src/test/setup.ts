class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.get(String(key)) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(String(key));
  }

  setItem(key: string, value: string): void {
    this.store.set(String(key), String(value));
  }
}

// Node 25+ exposes a global localStorage getter that returns undefined without
// --localstorage-file. Vitest's jsdom environment skips copying window.localStorage
// when the key already exists on globalThis, so provide an in-memory fallback.
let current: Storage | undefined;
try {
  current = window.localStorage;
} catch {
  current = undefined;
}
if (!current) {
  Object.defineProperty(window, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
    enumerable: true,
    writable: true,
  });
}
