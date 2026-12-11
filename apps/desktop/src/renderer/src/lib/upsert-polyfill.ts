/* Map/WeakMap.prototype.getOrInsert and getOrInsertComputed (TC39 "upsert"). pdf.js 6 calls them,
   and Electron's Chromium doesn't ship them yet. Loaded in the page and in the pdf.js worker. */
type Upsert = {
  has(key: unknown): boolean
  get(key: unknown): unknown
  set(key: unknown, value: unknown): unknown
}

for (const Ctor of [Map, WeakMap]) {
  const proto = Ctor.prototype as unknown as Record<string, unknown>
  if (typeof proto.getOrInsertComputed !== 'function') {
    Object.defineProperty(proto, 'getOrInsertComputed', {
      configurable: true,
      writable: true,
      value(this: Upsert, key: unknown, compute: (key: unknown) => unknown) {
        if (this.has(key)) return this.get(key)
        const value = compute(key)
        this.set(key, value)
        return value
      }
    })
  }
  if (typeof proto.getOrInsert !== 'function') {
    Object.defineProperty(proto, 'getOrInsert', {
      configurable: true,
      writable: true,
      value(this: Upsert, key: unknown, value: unknown) {
        if (!this.has(key)) this.set(key, value)
        return this.get(key)
      }
    })
  }
}

export {}
