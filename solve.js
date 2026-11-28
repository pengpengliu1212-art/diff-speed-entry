// diffspeed-entry: a faster drop-in for makefun-diff 1.0.0 (see README.md). run(input) returns makefun-diff 1.0.0's
// patch of one case's { old, new } as one string, exactly as the reference (baselines/makefun-diff/vendor/
// makefun-diff/index.js in the kit) does. The work is the wasm module inlined below as base64 — its source is
// src/solve.ts, src/diff.ts and src/json.ts in this repository, compiled by build.mjs — and this file is only the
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
/** The trace's cells: rows enough for 6000-odd edits, past twice the most a generated case takes. */
let traceCells = 20_000_000;

/** The module: solve(oldPtr, oldBytes, ...), decodeJson(src, len, dst), escapeJson(src, units, dst). */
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

  const jsonPtr = 64;
  const arenaPtr = align8(jsonPtr + fileLen);
  const arenaBytes = 2 * fileLen + 16;
  const base = align8(arenaPtr + arenaBytes);
  room(c, base).set(FORMAT, 0);
  new Uint8Array(c.memory.buffer).set(json, jsonPtr);

  const pieces = [];
  for (let k = 0; k < olds.length; k++) {
    for (let attempt = 0; attempt < 12; attempt++) {
      room(c, base);
      const oldPtr = arenaPtr;
      const oldUnits = c.decodeJson(jsonPtr + olds[k], fileLen - olds[k], oldPtr);
      const oldBytes = 2 * oldUnits;
      const newPtr = align8(oldPtr + oldBytes);
      const newUnits = c.decodeJson(jsonPtr + news[k], fileLen - news[k], newPtr);
      const newBytes = 2 * newUnits;
      if (oldBytes + newBytes > arenaBytes) throw new Error('diffspeed: the texts outgrew the arena');
      let scratchBytes = 18 * (oldBytes + newBytes) + 8192;
      let outBytes = oldBytes + newBytes + 2 * 1024 * 1024;
      const outPtr = align8(newPtr + newBytes);
      const tracePtr = align8(outPtr + outBytes);
      const scratchPtr = align8(tracePtr + traceCells * 4);
      const escPtr = align8(scratchPtr + scratchBytes);
      room(c, escPtr + 3 * outBytes + 64);
      const len = c.solve(0, oldPtr, oldBytes, newPtr, newBytes, scratchPtr, scratchBytes, outPtr, outBytes, tracePtr, traceCells);
      if (len === -1) {
        traceCells *= 2;
        continue;
      }
      if (len === -3) {
        scratchBytes *= 2;
        continue;
      }
      if (len === -2) {
        outBytes *= 2;
        continue;
      }
      if (len < 0) throw new Error(`diffspeed: the core answered ${len}`);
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
  let scratchBytes = 18 * (oldLen + newLen) + 8192;
  let outBytes = oldLen + newLen + 2 * 1024 * 1024;
  for (let attempt = 0; attempt < 8; attempt++) {
    const fmtPtr = 0;
    const oldPtr = (FORMAT.length + 3) & ~3;
    const newPtr = (oldPtr + oldLen + 3) & ~3;
    const scratchPtr = (newPtr + newLen + 3) & ~3;
    const tracePtr = (scratchPtr + scratchBytes + 7) & ~7;
    const outPtr = tracePtr + traceCells * 4;
    const buf = Buffer.from(room(c, outPtr + outBytes).buffer);
    buf.set(FORMAT, fmtPtr);
    buf.write(input.old, oldPtr, 'utf16le');
    buf.write(input.new, newPtr, 'utf16le');
    const len = c.solve(
      fmtPtr,
      oldPtr,
      oldLen,
      newPtr,
      newLen,
      scratchPtr,
      scratchBytes,
      outPtr,
      outBytes,
      tracePtr,
      traceCells,
    );
    if (len === -1) {
      traceCells *= 2;
      continue;
    }
    if (len === -3) {
      scratchBytes *= 2;
      continue;
    }
    if (len === -2) {
      outBytes *= 2;
      continue;
    }
    if (len < 0) throw new Error(`diffspeed: the core answered ${len}`);
    return Buffer.from(c.memory.buffer, outPtr, len).toString('utf16le');
  }
  throw new Error('diffspeed: the core ran out of room');
}
