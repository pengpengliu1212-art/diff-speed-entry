// diffspeed-entry: a faster drop-in for makefun-diff 1.0.0 (see README.md). run(input) returns makefun-diff 1.0.0's
// patch of one case's { old, new } as one string, exactly as the reference (baselines/makefun-diff/vendor/
// makefun-diff/index.js in the kit) does. The work is the wasm module inlined below as base64 — its source is
// src/solve.ts, src/diff.ts, src/diff32.ts and src/json.ts here, compiled by build.mjs — and this file is only the
// shell around it: the JSON of the cases going in and the JSON of the answers coming out never become a JavaScript
// string or object.
// ------------------------------------------------------------------ the answer, from the wasm module

const WASM_B64 = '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';

const PAGE = 65536;

/** The patch's fixed words as ASCII, written into the module's memory once: the module holds no string literals. */
const FORMAT = Buffer.from('makefun-diff/1 old= new= hunks= deleted= inserted=', 'latin1');

/** The keys a case's texts sit under, as cases.json spells them. */
const KEY_OLD = Buffer.from('"old"', 'latin1');
const KEY_NEW = Buffer.from('"new"', 'latin1');

const QUOTE = 34;
const COMMA = 44;
const LBRACKET = 91;
const RBRACKET = 93;

/** The wasm instance's exports, compiled once on the first case. */
let CORE = null;

/** The module: solve(...), decodeJson(src, len, dst), escapeJson(src, units, dst). */
function core() {
  if (CORE === null) {
    const bytes = Buffer.from(WASM_B64, 'base64');
    CORE = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
  }
  return CORE;
}

/** Grows the module's memory to hold `bytes` and returns a byte view of it. */
function room(c, bytes) {
  const mem = c.memory;
  if (mem.buffer.byteLength < bytes) mem.grow(Math.ceil((bytes - mem.buffer.byteLength) / PAGE));
  return new Uint8Array(mem.buffer);
}

const align8 = (n) => (n + 7) & ~7;

/**
 * The offset of a JSON string's body, given the offset just past its key: past the whitespace, the colon, the
 * whitespace and the opening quote.
 */
function bodyAt(json, i, end) {
  let p = i;
  while (p < end) {
    const ch = json[p];
    if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13) break;
    p++;
  }
  if (json[p] !== 58) return -1; // ':'
  p++;
  while (p < end) {
    const ch = json[p];
    if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13) break;
    p++;
  }
  return json[p] === QUOTE ? p + 1 : -1;
}

/** Every `"old"`/`"new"` in cases.json, as the offsets of their string bodies, in the order they appear. */
function spans(json) {
  const n = json.length;
  const olds = [];
  const news = [];
  let p = 0;
  while ((p = json.indexOf(KEY_OLD, p)) >= 0) {
    olds.push(bodyAt(json, p + 5, n));
    p += 5;
  }
  p = 0;
  while ((p = json.indexOf(KEY_NEW, p)) >= 0) {
    news.push(bodyAt(json, p + 5, n));
    p += 5;
  }
  return { olds, news };
}

/**
 * answers.json's bytes for cases.json's `json` (a Buffer or a Uint8Array of its UTF-8), the JSON array of the
 * module's answers in the cases' order. The cases' texts are decoded from the JSON and the patch is written as JSON
 * by the module itself; no case's text and no answer is ever a JavaScript string.
 */
export function answersOf(json) {
  const c = core();
  if (!Buffer.isBuffer(json)) json = Buffer.from(json.buffer, json.byteOffset, json.byteLength);
  const fileLen = json.length;
  const { olds, news } = spans(json);
  if (olds.length !== news.length || olds.some((v) => v < 0) || news.some((v) => v < 0)) return answersOfStrings(json);
  if (olds.length === 0 && fileLen > 2) return answersOfStrings(json); // not the shape this scanner reads: read it as JSON

  // One case's JSON bytes are copied into the module on their own, over one reused stretch: the bytes a run pages in
  // are one case's, not the whole file's.
  const froms = new Array(olds.length);
  const tos = new Array(olds.length);
  let rawCap = 0;
  for (let k = 0; k < olds.length; k++) {
    froms[k] = olds[k];
    tos[k] = k + 1 < olds.length ? olds[k + 1] : fileLen;
    if (tos[k] - froms[k] > rawCap) rawCap = tos[k] - froms[k];
  }
  const rawPtr = 64;
  const arenaPtr = align8(rawPtr + rawCap);
  const arenaBytes = 2 * rawCap + 16;
  room(c, align8(arenaPtr + arenaBytes)).set(FORMAT, 0);

  const pieces = [];
  for (let k = 0; k < olds.length; k++) {
    const from = froms[k];
    const to = tos[k];
    room(c, arenaPtr);
    new Uint8Array(c.memory.buffer, rawPtr, to - from).set(json.subarray(from, to));
    const oldPtr0 = arenaPtr;
    const oldUnits = c.decodeJson(rawPtr + (olds[k] - from), to - olds[k], oldPtr0);
    const oldBytes = 2 * oldUnits;
    const newPtr = align8(arenaPtr + oldBytes);
    const newUnits = c.decodeJson(rawPtr + (news[k] - from), to - news[k], newPtr);
    const newBytes = 2 * newUnits;
    if (oldBytes + newBytes > arenaBytes) throw new Error('diffspeed: the texts outgrew the arena');
    // The patch's room, then everything above it the module's own: it sizes the scratch from the exact line counts
    // and grows the search's trace as the rows need it.
    let outCap = 2 * (oldBytes + newBytes) + 65536;
    for (let attempt = 0; attempt < 8; attempt++) {
      const outPtr = align8(newPtr + newBytes);
      const workPtr = align8(outPtr + outCap);
      room(c, workPtr);
      const len = c.solve(0, oldPtr0, oldBytes, newPtr, newBytes, outPtr, outCap, workPtr);
      if (len === -2) {
        outCap *= 2;
        continue;
      }
      if (len < 0) throw new Error(`diffspeed: the core answered ${len}`);
      // The answer's JSON, escaped above everything the module has used: the worst a code unit takes is six bytes.
      const escPtr = align8(c.memory.buffer.byteLength);
      room(c, escPtr + 3 * len + 64);
      const escLen = c.escapeJson(outPtr, len >> 1, escPtr);
      // Copied out here: the next case's texts and patch are written over this region.
      const piece = Buffer.allocUnsafe(escLen);
      piece.set(new Uint8Array(c.memory.buffer, escPtr, escLen));
      pieces.push(piece);
      break;
    }
  }

  // The JSON array itself: ["...", "..."].
  let total = 2 + Math.max(0, pieces.length - 1);
  for (const p of pieces) total += p.length + 2;
  const out = Buffer.allocUnsafe(total);
  out[0] = LBRACKET;
  let at = 1;
  for (let k = 0; k < pieces.length; k++) {
    if (k > 0) out[at++] = COMMA;
    out[at++] = QUOTE;
    out.set(pieces[k], at);
    at += pieces[k].length;
    out[at++] = QUOTE;
  }
  out[at] = RBRACKET;
  return out;
}

/** The slow path: cases.json read the way a driver reads any JSON, each case answered through run(). */
function answersOfStrings(json) {
  const bytes = Buffer.isBuffer(json) ? json : Buffer.from(json.buffer, json.byteOffset, json.byteLength);
  const cases = JSON.parse(bytes.toString('utf8'));
  const answers = [];
  for (const k of cases) answers.push(run(k.input));
  return Buffer.from(JSON.stringify(answers), 'utf8');
}

/** make.fun's own patch of input.old into input.new (the header). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const c = core();
  // A text's lines are its code units split after every newline, so its UTF-16LE bytes carry them exactly: no line is
  // ever built here, and both texts are written straight into the module's memory.
  const oldLen = input.old.length * 2;
  const newLen = input.new.length * 2;
  const fmtPtr = 0;
  const oldPtr = (FORMAT.length + 3) & ~3;
  const newPtr = (oldPtr + oldLen + 3) & ~3;
  let outCap = 2 * (oldLen + newLen) + 65536;
  for (let attempt = 0; attempt < 8; attempt++) {
    const outPtr = (newPtr + newLen + 7) & ~7;
    const workPtr = (outPtr + outCap + 7) & ~7;
    const buf = Buffer.from(room(c, workPtr).buffer);
    buf.set(FORMAT, fmtPtr);
    buf.write(input.old, oldPtr, 'utf16le');
    buf.write(input.new, newPtr, 'utf16le');
    const len = c.solve(fmtPtr, oldPtr, oldLen, newPtr, newLen, outPtr, outCap, workPtr);
    if (len === -2) {
      outCap *= 2;
      continue;
    }
    if (len < 0) throw new Error(`diffspeed: the core answered ${len}`);
    return Buffer.from(c.memory.buffer, outPtr, len).toString('utf16le');
  }
  throw new Error('diffspeed: the core ran out of room');
}
