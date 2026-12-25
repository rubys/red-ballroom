// Red Ballroom compiled to WebAssembly: open an event's database, then answer requests with it.
// Works the same in Node, a page, or a worker.

const METHODS = { GET: 0, POST: 1, PUT: 2, DELETE: 3, PATCH: 4, HEAD: 5 };
const enc = new TextEncoder();
const dec = new TextDecoder();

export class RedBallroom {
  static async load(wasm) {
    const { instance } = await WebAssembly.instantiate(wasm, {});
    instance.exports.__wasm_call_ctors?.();
    return new RedBallroom(instance.exports);
  }

  constructor(exports) { this.e = exports; this.handle = 0n; }

  // Bytes in wasm memory for the length of fn(ptr, len).
  #with(bytes, fn) {
    const n = bytes.length;
    const p = n ? this.e.blood_alloc(n, 16) >>> 0 : 0;
    if (n && !p) throw new Error('out of memory');
    if (n) new Uint8Array(this.e.memory.buffer, p, n).set(bytes);
    try { return fn(p, n); } finally { if (n) this.e.blood_free(p, n); }
  }

  #read(len, fn) {
    const p = this.e.blood_alloc(Math.max(len, 1), 16) >>> 0;
    try {
      const n = fn(p, len) >>> 0;
      return new Uint8Array(this.e.memory.buffer, p, n).slice();
    } finally { this.e.blood_free(p, Math.max(len, 1)); }
  }

  // `config`: NAME=value lines, as bin/showcase reads from its environment; `head`: the text of
  // each page's <head>.
  open(image, { config = '', head = '' } = {}) {
    if (this.handle) this.e.rb_close(this.handle);
    this.handle = this.#with(image, (ip, il) =>
      this.#with(enc.encode(config), (cp, cl) =>
        this.#with(enc.encode(head), (hp, hl) => this.e.rb_open(ip, il, cp, cl, hp, hl))));
    if (!this.handle) throw new Error('rb_open failed');
  }

  // Returns { status, contentType, headers, body (Uint8Array), changed }.
  request(method, target, { headers = '', body = '' } = {}) {
    const bodyBytes = typeof body === 'string' ? enc.encode(body) : body;
    const len = this.#with(enc.encode(target), (tp, tl) =>
      this.#with(enc.encode(headers), (hp, hl) =>
        this.#with(bodyBytes, (bp, bl) =>
          this.e.rb_request(this.handle, BigInt(Date.now()) * 1000000n, METHODS[method.toUpperCase()] ?? 0,
            tp, tl, hp, hl, bp, bl)))) >>> 0;
    const answer = this.#read(len, (p, n) => this.e.rb_read(this.handle, p, n));
    let at = 0;
    const line = () => { const i = answer.indexOf(10, at); const s = dec.decode(answer.subarray(at, i)); at = i + 1; return s; };
    const status = Number(line()), contentType = line(), hlen = Number(line());
    const head = dec.decode(answer.subarray(at, at + hlen));
    const out = answer.subarray(at + hlen);
    const headerPairs = head.split('\r\n').filter(Boolean).map(l => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; });
    return { status, contentType, headers: headerPairs, body: out, changed: this.changed() };
  }

  text(method, target, opts) { const r = this.request(method, target, opts); return { ...r, body: dec.decode(r.body) }; }

  changed() {
    let changed = false;
    this.#with(new Uint8Array(4), (p) => { this.e.rb_image_len(this.handle, p, 1); changed = new Uint32Array(this.e.memory.buffer, p, 1)[0] === 1; });
    return changed;
  }

  // The database's bytes, with every change made so far.
  image() {
    const len = this.#with(new Uint8Array(4), p => this.e.rb_image_len(this.handle, p, 1)) >>> 0;
    return this.#read(len, (p, n) => this.e.rb_image(this.handle, p, n));
  }
}
