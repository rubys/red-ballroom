// Red Ballroom compiled to WebAssembly: load the tables judging reads (the JSON the server's
// GET /offline/{judge}/data answers), then answer requests from them. What the judge changes comes
// back from changes(), to keep and to post to the server; apply() puts it back after a fresh load.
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

  get #now() { return BigInt(Date.now()) * 1000000n; }

  // `data`: the server's JSON, as bytes or text; `config`: NAME=value lines, as bin/showcase reads
  // from its environment; `head`: the text of each page's <head>; `judge`: whose changes to track.
  open(data, { config = '', head = '', judge = 0 } = {}) {
    if (this.handle) this.e.rb_close(this.handle);
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    this.handle = this.#with(bytes, (dp, dl) =>
      this.#with(enc.encode(config), (cp, cl) =>
        this.#with(enc.encode(head), (hp, hl) => this.e.rb_open(dp, dl, cp, cl, hp, hl, judge, this.#now))));
    if (!this.handle) throw new Error('rb_open failed');
    if (!this.e.rb_loaded(this.handle)) throw new Error(`rb_open: ${dec.decode(this.#answer())}`);
  }

  #answer() {
    const len = this.e.rb_answer_len(this.handle) >>> 0;
    return this.#read(len, (p, n) => this.e.rb_read(this.handle, p, n));
  }

  // Returns { status, contentType, headers, body (Uint8Array), changed }.
  request(method, target, { headers = '', body = '' } = {}) {
    const bodyBytes = typeof body === 'string' ? enc.encode(body) : body;
    const len = this.#with(enc.encode(target), (tp, tl) =>
      this.#with(enc.encode(headers), (hp, hl) =>
        this.#with(bodyBytes, (bp, bl) =>
          this.e.rb_request(this.handle, this.#now, METHODS[method.toUpperCase()] ?? 0,
            tp, tl, hp, hl, bp, bl)))) >>> 0;
    const answer = this.#read(len, (p, n) => this.e.rb_read(this.handle, p, n));
    let at = 0;
    const line = () => { const i = answer.indexOf(10, at); const s = dec.decode(answer.subarray(at, i)); at = i + 1; return s; };
    const status = Number(line()), contentType = line(), hlen = Number(line());
    const head = dec.decode(answer.subarray(at, at + hlen));
    const out = answer.subarray(at + hlen);
    const headerPairs = head.split('\r\n').filter(Boolean).map(l => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; });
    return { status, contentType, headers: headerPairs, body: out, changed: this.e.rb_changed(this.handle) === 1 };
  }

  text(method, target, opts) { const r = this.request(method, target, opts); return { ...r, body: dec.decode(r.body) }; }

  // What the judge has changed since the data was loaded, as the JSON text the server's
  // POST /offline/{judge}/changes takes.
  changes() {
    const len = this.e.rb_changes(this.handle, this.#now) >>> 0;
    if (!len) throw new Error('rb_changes failed');
    return dec.decode(this.#read(len, (p, n) => this.e.rb_read(this.handle, p, n)));
  }

  // Puts back changes() from before a fresh open().
  apply(changes) {
    const ok = this.#with(enc.encode(changes), (p, n) => this.e.rb_apply(this.handle, this.#now, p, n));
    if (!ok) throw new Error('rb_apply failed');
  }
}
