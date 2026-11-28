// diffspeed-entry's whole answer, in AssemblyScript: the two texts come in as UTF-16LE bytes, the patch goes out the
// same way. Splitting the lines, interning them, the search (diff.ts) and writing the patch all happen here, so the
// module never builds a line string, a map or a JSON fragment.
//
// The rule is makefun-diff 1.0.0's, exactly as the reference states it (see solve.js).

import { diff } from './diff';
import { diff32 } from './diff32';
export { decodeJson, escapeJson } from './json';

const FNV_OFFSET: u32 = 2166136261;
const FNV_PRIME: u32 = 16777619;
const NL: i32 = 10;

/** The number of lines of a text of `bytes` (UTF-16LE): one after every 0x0A, and one at the end without one. */
function countLines(p: i32, bytes: i32): i32 {
  const NLV: v128 = i16x8.splat(<i16>NL);
  const units: i32 = bytes >> 1;
  let count: i32 = 0;
  let i: i32 = 0;
  while (i + 8 <= units) {
    count += popcnt(i16x8.bitmask(i16x8.eq(v128.load(p + (i << 1)), NLV)));
    i += 8;
  }
  while (i < units) {
    if (load<u16>(p + (i << 1)) == NL) count++;
    i++;
  }
  if (bytes > 0 && load<u16>(p + bytes - 2) != NL) count++;
  return count;
}

/** A line's hash: its bytes [s, e), four code units folded in per multiply. */
function hashUnits(p: i32, s: i32, e: i32): u32 {
  let h: u64 = 0xcbf29ce484222325;
  let i: i32 = s;
  while (i + 8 <= e) {
    h = (h ^ load<u64>(p + i)) * 0x100000001b3;
    i += 8;
  }
  let t: u64 = 0;
  while (i < e) {
    t = (t << 16) | <u64>load<u16>(p + i);
    i += 2;
  }
  h = (h ^ t) * 0x100000001b3;
  return <u32>(h >> 32) ^ <u32>h;
}

/**
 * One text's lines: their starts, one past each, and their ids — hashed and interned — in one eight-lane scan for the
 * newlines and one hash a line, the hash over the line's own bytes from its start so equal lines hash alike.
 */
function splitText(p: i32, bytes: i32, starts: i32, ids: i32, ref: i32): void {
  const NLV: v128 = i16x8.splat(<i16>NL);
  const units: i32 = bytes >> 1;
  let line: i32 = 0;
  let start: i32 = 0;
  let i: i32 = 0;
  store<i32>(starts, 0);
  while (i + 8 <= units) {
    let m: i32 = i16x8.bitmask(i16x8.eq(v128.load(p + (i << 1)), NLV));
    if (m == 0) {
      i += 8;
      continue;
    }
    while (m != 0) {
      const at: i32 = i + ctz<i32>(m);
      m &= m - 1;
      const e: i32 = (at + 1) << 1;
      store<i32>(starts + ((line + 1) << 2), e);
      store<i32>(ids + (line << 2), intern(ref + line, hashUnits(p, start, e), start, e));
      line++;
      start = e;
    }
    i += 8;
  }
  while (i < units) {
    if (load<u16>(p + (i << 1)) == NL) {
      const e: i32 = (i + 1) << 1;
      store<i32>(starts + ((line + 1) << 2), e);
      store<i32>(ids + (line << 2), intern(ref + line, hashUnits(p, start, e), start, e));
      line++;
      start = e;
    }
    i++;
  }
  if (start < bytes) {
    store<i32>(starts + ((line + 1) << 2), bytes);
    store<i32>(ids + (line << 2), intern(ref + line, hashUnits(p, start, bytes), start, bytes));
  }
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

/**
 * One line's id: the id of an equal line already interned, else a fresh one. Each id's line is kept as its bytes'
 * address and length in one word (gRefs), so a probe reads the line it compares in one load, not three.
 */
function intern(ref: i32, h: u32, s: i32, e: i32): i32 {
  const text: i32 = ref < gN ? gOld : gNew;
  const len: i32 = e - s;
  let slot: i32 = <i32>h & gMask;
  while (true) {
    const at: i32 = gTable + (slot << 2);
    const have: i32 = load<i32>(at);
    if (have == 0) {
      gNext++;
      store<i32>(at, gNext);
      store<u64>(gRefs + ((gNext - 1) << 3), <u64>(text + s) | (<u64>len << 32));
      return gNext - 1;
    }
    const packed: u64 = load<u64>(gRefs + ((have - 1) << 3));
    if (<i32>(packed >> 32) == len && sameBytes(<i32>packed, text + s, len)) return have - 1;
    slot = (slot + 1) & gMask;
  }
  return -1;
}

/** Grows the module's memory so that at least `bytes` of it exist. */
function ensure(bytes: i32): void {
  const have: i32 = memory.size() << 16;
  if (have < bytes) memory.grow((bytes - have + 65535) >> 16);
}

/** The scratch a case needs, exactly: the four line arrays, the id refs, the id table and the regions. */
function scratchNeed(n: i32, m: i32): i32 {
  let size: i32 = 8;
  while (size < (n + m) * 2) size <<= 1;
  return ((n + 2) << 2) + ((n + 2) << 2) + ((m + 2) << 2) + ((m + 2) << 2) + ((n + m + 2) << 3) +
    (size << 2) + ((n + m + 2) << 4) + 64;
}

/**
 * oldPtr/newPtr: the two texts, UTF-16LE, oldBytes/newBytes long. out: room for the patch. workPtr: where the module's
 * own working memory may start (the bytes above it are the module's to grow into: the scratch, then the search's
 * trace). Returns the patch's length in bytes, or a negative fault.
 */
export function solve(
  fmtPtr: i32,
  oldPtr: i32,
  oldBytes: i32,
  newPtr: i32,
  newBytes: i32,
  outPtr: i32,
  outCap: i32,
  workPtr: i32,
): i32 {
  const n: i32 = countLines(oldPtr, oldBytes);
  const m: i32 = countLines(newPtr, newBytes);
  gN = n;
  gM = m;
  gOld = oldPtr;
  gNew = newPtr;

  // The working memory: a line's start per line (one past the last), its id, then the id table. Sized from the line
  // counts, not from the texts' bytes: a case of four million one-character lines still needs only its lines' worth.
  const need: i32 = scratchNeed(n, m);
  ensure(workPtr + need + (1 << 21)); // and a first 2 MiB of trace
  let p: i32 = workPtr;
  gStarts0 = p;
  p += (n + 2) << 2;
  const ids0: i32 = p;
  p += (n + 2) << 2; // one spare int for the core's sentinel
  gStarts1 = p;
  p += (m + 2) << 2;
  const ids1: i32 = p;
  p += (m + 2) << 2;
  gRefs = p;
  p += (n + m + 2) << 3; // one packed (address, length) word a line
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
  const tracePtr: i32 = (p + 7) & ~7;
  gNext = 0;

  // Split, hash and intern both texts, one pass each: a line's id is shared by both texts.
  splitText(oldPtr, oldBytes, gStarts0, ids0, 0);
  splitText(newPtr, newBytes, gStarts1, ids1, n);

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
  // The trace's room: all of the memory above the scratch, in u16 cells (or u32, for a text of 65535 lines or more).
  const memEnd: i32 = memory.size() << 16;
  if (an > 0 && bn > 0) {
    // the core reads one line past each end, so a sentinel closes both
    store<i32>(aIds + (an << 2), -1);
    store<i32>(bIds + (bn << 2), -2);
    r = an < 65535
      ? diff(aIds, bIds, an, bn, tracePtr, regions, (memEnd - tracePtr) >> 1)
      : diff32(aIds, bIds, an, bn, tracePtr, regions, (memEnd - tracePtr) >> 2);
    if (r < 0) return -3;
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
  let q: i32 = text + s;
  let n: i32 = load<i32>(starts + ((i + 1) << 2)) - s;
  // Inline, eight bytes at a time: a call to memory.copy costs more than the line it copies.
  while (n >= 8) {
    store<u64>(out, load<u64>(q));
    out += 8;
    q += 8;
    n -= 8;
  }
  if (n >= 4) {
    store<u32>(out, load<u32>(q));
    out += 4;
    q += 4;
    n -= 4;
  }
  if (n == 2) {
    store<u16>(out, load<u16>(q));
    out += 2;
  }
  if (bare && i == count - 1) {
    store<u16>(out, NL);
    store<u16>(out + 2, 37); // '%'
    store<u16>(out + 4, NL);
    out += 6;
  }
  return out;
}
