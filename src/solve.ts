// diffspeed-entry's whole answer, in AssemblyScript: the two texts come in as UTF-16LE bytes, the patch goes out the
// same way. Splitting the lines, interning them, the search (diff.ts) and writing the patch all happen here, so the
// module never builds a line string, a map or a JSON fragment.
//
// The rule is makefun-diff 1.0.0's, exactly as the reference states it (see solve.js).

import { diff } from './diff';
export { decodeJson, escapeJson } from './json';

const FNV_OFFSET: u32 = 2166136261;
const FNV_PRIME: u32 = 16777619;
const NL: i32 = 10;

/** The number of lines of a text of `bytes` (UTF-16LE): one after every 0x0A, and one at the end without one. */
function countLines(p: i32, bytes: i32): i32 {
  let i: i32 = 0;
  let count: i32 = 0;
  let last: i32 = 0;
  const units: i32 = bytes >> 1;
  while (i < units) {
    if (load<u16>(p + (i << 1)) == NL) {
      count++;
      last = (i + 1) << 1;
    }
    i++;
  }
  if (last < bytes) count++;
  return count;
}

/** Whether a text's last line ends with no newline. */
function endsBare(p: i32, bytes: i32): bool {
  if (bytes == 0) return false;
  return load<u16>(p + bytes - 2) != NL;
}

/** The two runs of `bytes` bytes are the same. */
function sameBytes(p: i32, q: i32, bytes: i32): bool {
  let i: i32 = 0;
  while (i + 4 <= bytes) {
    if (load<i32>(p + i) != load<i32>(q + i)) return false;
    i += 4;
  }
  while (i < bytes) {
    if (load<u16>(p + i) != load<u16>(q + i)) return false;
    i += 2;
  }
  return true;
}

/** Writes `len` ASCII bytes of `src` at `p` as UTF-16 code units; returns the pointer past them. */
function ascii(p: i32, src: i32, len: i32): i32 {
  for (let i = 0; i < len; i++) store<u16>(p + (i << 1), <u16>load<u8>(src + i));
  return p + (len << 1);
}

/** Writes a whole number at `p`; returns the pointer past it. */
function num(p: i32, v: i32): i32 {
  if (v < 0) {
    store<u16>(p, 45);
    p += 2;
    v = -v;
  }
  if (v == 0) {
    store<u16>(p, 48);
    return p + 2;
  }
  let digits: i32 = 1;
  let t: i32 = v;
  while (t >= 10) {
    t = t / 10;
    digits++;
  }
  let q: i32 = p + (digits << 1);
  while (v > 0) {
    q -= 2;
    store<u16>(q, <u16>(48 + (v % 10)));
    v = v / 10;
  }
  return p + (digits << 1);
}

// The case being solved: both texts' line starts and ids, the id table and the ids' first lines.
let gN: i32 = 0;
let gM: i32 = 0;
let gOld: i32 = 0;
let gNew: i32 = 0;
let gStarts0: i32 = 0;
let gStarts1: i32 = 0;
let gIds: i32 = 0;
let gRefs: i32 = 0;
let gTable: i32 = 0;
let gMask: i32 = 0;
let gNext: i32 = 0;

/** One line's id: the id of an equal line already interned, else a fresh one. */
function intern(ref: i32, h: u32, s: i32, e: i32): i32 {
  const isOld: bool = ref < gN;
  const text: i32 = isOld ? gOld : gNew;
  let slot: i32 = <i32>h & gMask;
  while (true) {
    const at: i32 = gTable + (slot << 2);
    const have: i32 = load<i32>(at);
    if (have == 0) {
      gNext++;
      store<i32>(at, gNext);
      store<i32>(gRefs + ((gNext - 1) << 2), ref);
      return gNext - 1;
    }
    const other: i32 = load<i32>(gRefs + ((have - 1) << 2));
    const starts: i32 = other < gN ? gStarts0 : gStarts1;
    const index: i32 = other < gN ? other : other - gN;
    const os: i32 = load<i32>(starts + (index << 2));
    const oe: i32 = load<i32>(starts + ((index + 1) << 2));
    if (oe - os == e - s && sameBytes((other < gN ? gOld : gNew) + os, text + s, e - s)) return have - 1;
    slot = (slot + 1) & gMask;
  }
  return -1;
}

/**
 * oldPtr/newPtr: the two texts, UTF-16LE, oldBytes/newBytes long. scratch: the module's own working memory. trace:
 * traceCells ints. out: room for the patch. Returns the patch's length in bytes, or a negative fault.
 */
export function solve(
  fmtPtr: i32,
  oldPtr: i32,
  oldBytes: i32,
  newPtr: i32,
  newBytes: i32,
  scratchPtr: i32,
  scratchBytes: i32,
  outPtr: i32,
  outCap: i32,
  tracePtr: i32,
  traceCells: i32,
): i32 {
  const n: i32 = countLines(oldPtr, oldBytes);
  const m: i32 = countLines(newPtr, newBytes);
  gN = n;
  gM = m;
  gOld = oldPtr;
  gNew = newPtr;

  // The working memory: a line's start per line (one past the last), its id, then the id table.
  let p: i32 = scratchPtr;
  gStarts0 = p;
  p += (n + 1) << 2;
  const ids0: i32 = p;
  p += (n + 1) << 2; // one spare int for the core's sentinel
  gStarts1 = p;
  p += (m + 1) << 2;
  const ids1: i32 = p;
  p += (m + 1) << 2;
  gRefs = p;
  p += (n + m) << 2;
  gIds = ids0;
  {
    let size: i32 = 8;
    while (size < (n + m) * 2) size <<= 1;
    gTable = p;
    p += size << 2;
    gMask = size - 1;
    memory.fill(gTable, 0, size << 2);
  }
  const regions: i32 = p;
  p += (n + m + 2) << 4;
  if (p - scratchPtr > scratchBytes) return -3;
  gNext = 0;

  // Split, hash and intern both texts, one pass each: a line's id is shared by both texts.
  {
    let h: u32 = FNV_OFFSET;
    let line: i32 = 0;
    let start: i32 = 0;
    let i: i32 = 0;
    const units: i32 = oldBytes >> 1;
    store<i32>(gStarts0, 0);
    while (i < units) {
      const c: u16 = load<u16>(oldPtr + (i << 1));
      h = (h ^ c) * FNV_PRIME;
      i++;
      if (c == NL) {
        const e: i32 = i << 1;
        store<i32>(gStarts0 + ((line + 1) << 2), e);
        store<i32>(ids0 + (line << 2), intern(line, h, start, e));
        line++;
        start = e;
        h = FNV_OFFSET;
      }
    }
    if (start < oldBytes) {
      store<i32>(gStarts0 + ((line + 1) << 2), oldBytes);
      store<i32>(ids0 + (line << 2), intern(line, h, start, oldBytes));
    }
  }
  {
    let h: u32 = FNV_OFFSET;
    let line: i32 = 0;
    let start: i32 = 0;
    let i: i32 = 0;
    const units: i32 = newBytes >> 1;
    store<i32>(gStarts1, 0);
    while (i < units) {
      const c: u16 = load<u16>(newPtr + (i << 1));
      h = (h ^ c) * FNV_PRIME;
      i++;
      if (c == NL) {
        const e: i32 = i << 1;
        store<i32>(gStarts1 + ((line + 1) << 2), e);
        store<i32>(ids1 + (line << 2), intern(n + line, h, start, e));
        line++;
        start = e;
        h = FNV_OFFSET;
      }
    }
    if (start < newBytes) {
      store<i32>(gStarts1 + ((line + 1) << 2), newBytes);
      store<i32>(ids1 + (line << 2), intern(n + line, h, start, newBytes));
    }
  }

  // The common prefix of lines, then the common suffix of what is left.
  let prefix: i32 = 0;
  while (prefix < n && prefix < m && load<i32>(ids0 + (prefix << 2)) == load<i32>(ids1 + (prefix << 2))) prefix++;
  let suffix: i32 = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    load<i32>(ids0 + ((n - 1 - suffix) << 2)) == load<i32>(ids1 + ((m - 1 - suffix) << 2))
  ) suffix++;
  const an: i32 = n - prefix - suffix;
  const bn: i32 = m - prefix - suffix;
  const aIds: i32 = ids0 + (prefix << 2);
  const bIds: i32 = ids1 + (prefix << 2);
  let r: i32 = 0;
  if (an > 0 && bn > 0) {
    // the core reads one line past each end, so a sentinel closes both
    store<i32>(aIds + (an << 2), -1);
    store<i32>(bIds + (bn << 2), -2);
    r = diff(aIds, bIds, an, bn, tracePtr, regions, traceCells);
    if (r < 0) return -1;
    // the regions are the search's, on the lines between the common prefix and suffix
    if (prefix > 0) {
      let k: i32 = 0;
      while (k < r) {
        const q: i32 = regions + (k << 4);
        store<i32>(q, load<i32>(q) + prefix);
        store<i32>(q + 4, load<i32>(q + 4) + prefix);
        k++;
      }
    }
  } else if (an > 0 || bn > 0) {
    store<i32>(regions, prefix);
    store<i32>(regions + 4, prefix);
    store<i32>(regions + 8, an);
    store<i32>(regions + 12, bn);
    r = 1;
  }

  // The patch: a header, then the hunks: change runs at most 2 * 3 kept lines apart share one.
  let hunks: i32 = 0;
  let deleted: i32 = 0;
  let inserted: i32 = 0;
  let i: i32 = 0;
  while (i < r) {
    const c: i32 = regions + ((r - 1 - i) << 4);
    deleted += load<i32>(c + 8);
    inserted += load<i32>(c + 12);
    if (i == 0) hunks++;
    else {
      const q: i32 = regions + ((r - i) << 4);
      if (load<i32>(c) - (load<i32>(q) + load<i32>(q + 8)) > 6) hunks++;
    }
    i++;
  }

  let out: i32 = outPtr;
  out = ascii(out, fmtPtr, 19); // "makefun-diff/1 old="
  out = num(out, n);
  out = ascii(out, fmtPtr + 19, 5); // " new="
  out = num(out, m);
  out = ascii(out, fmtPtr + 24, 7); // " hunks="
  out = num(out, hunks);
  out = ascii(out, fmtPtr + 31, 9); // " deleted="
  out = num(out, deleted);
  out = ascii(out, fmtPtr + 40, 10); // " inserted="
  out = num(out, inserted);
  store<u16>(out, NL);
  out += 2;

  const bareOld: bool = endsBare(oldPtr, oldBytes);
  const bareNew: bool = endsBare(newPtr, newBytes);
  i = 0;
  while (i < r) {
    const from: i32 = i;
    let to: i32 = i + 1;
    while (to < r) {
      const c: i32 = regions + ((r - 1 - to) << 4);
      const pre: i32 = regions + ((r - to) << 4);
      if (load<i32>(c) - (load<i32>(pre) + load<i32>(pre + 8)) > 6) break;
      to++;
    }
    const first: i32 = regions + ((r - 1 - from) << 4);
    const last: i32 = regions + ((r - 1 - (to - 1)) << 4);
    const fo: i32 = load<i32>(first);
    const fp: i32 = load<i32>(first + 4);
    const lo: i32 = load<i32>(last);
    const lp: i32 = load<i32>(last + 4);
    const oldStart: i32 = fo > 3 ? fo - 3 : 0;
    const newStart: i32 = fp - (fo - oldStart);
    let after: i32 = n - (lo + load<i32>(last + 8));
    if (after > 3) after = 3;
    const oldEnd: i32 = lo + load<i32>(last + 8) + after;
    const newEnd: i32 = lp + load<i32>(last + 12) + after;
    store<u16>(out, 64); // '@'
    store<u16>(out + 2, 32);
    out += 4;
    out = num(out, oldStart + 1);
    store<u16>(out, 32);
    out += 2;
    out = num(out, oldEnd - oldStart);
    store<u16>(out, 32);
    out += 2;
    out = num(out, newStart + 1);
    store<u16>(out, 32);
    out += 2;
    out = num(out, newEnd - newStart);
    store<u16>(out, NL);
    out += 2;

    let at: i32 = oldStart;
    let j: i32 = from;
    while (j < to) {
      const c: i32 = regions + ((r - 1 - j) << 4);
      const co: i32 = load<i32>(c);
      const cp: i32 = load<i32>(c + 4);
      const cdel: i32 = load<i32>(c + 8);
      const cins: i32 = load<i32>(c + 12);
      while (at < co) {
        out = lineOf(out, 61, gStarts0, oldPtr, at, n, bareOld);
        at++;
      }
      let k: i32 = 0;
      while (k < cdel) {
        out = lineOf(out, 45, gStarts0, oldPtr, co + k, n, bareOld);
        k++;
      }
      k = 0;
      while (k < cins) {
        out = lineOf(out, 43, gStarts1, newPtr, cp + k, m, bareNew);
        k++;
      }
      at = co + cdel;
      j++;
    }
    while (at < oldEnd) {
      out = lineOf(out, 61, gStarts0, oldPtr, at, n, bareOld);
      at++;
    }
    i = to;
  }
  if (out - outPtr > outCap) return -2;
  return out - outPtr;
}

/** Writes one patch line: its op, the line's own bytes, and "\n%" when the line ended its text without a newline. */
function lineOf(out: i32, op: i32, starts: i32, text: i32, i: i32, count: i32, bare: bool): i32 {
  store<u16>(out, <u16>op);
  out += 2;
  const s: i32 = load<i32>(starts + (i << 2));
  const e: i32 = load<i32>(starts + ((i + 1) << 2));
  memory.copy(out, text + s, e - s);
  out += e - s;
  if (bare && i == count - 1) {
    store<u16>(out, NL);
    store<u16>(out + 2, 37); // '%'
    store<u16>(out + 4, NL);
    out += 6;
  }
  return out;
}
