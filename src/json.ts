// The JSON on both sides of the answer, in the module: the case texts are read out of cases.json's bytes without ever
// building a JavaScript string (decodeJson), and the patch is written as the answer's JSON string body without one
// either (escapeJson). Both go through the same rules V8's JSON.parse and JSON.stringify do, escape for escape and
// byte for byte (see the tests: every one of the 65,536 code units, every JSON escape, and the practice set's own
// text compared with JSON.parse).
//
// decodeJson reads a JSON string's body — the bytes after its opening quote — and writes its code units as UTF-16LE;
// it stops at the closing quote. escapeJson reads UTF-16LE code units and writes the JSON string body that
// JSON.stringify writes for them: ", \ and the controls escaped, the other non-ASCII as UTF-8, and a lone surrogate as
// \ud800-style (well-formed JSON.stringify escapes those too).

const QUOTE: i32 = 34;
const BACKSLASH: i32 = 92;

/** The value of the hex digits of a \uXXXX escape at p. */
function hex4(p: i32): i32 {
  let v: i32 = 0;
  for (let i = 0; i < 4; i++) {
    const c: i32 = load<u8>(p + i);
    let d: i32 = 0;
    if (c >= 48 && c <= 57) d = c - 48;
    else if (c >= 97 && c <= 102) d = c - 87;
    else if (c >= 65 && c <= 70) d = c - 55;
    v = (v << 4) | d;
  }
  return v;
}

/**
 * Decodes the JSON string body at `src` (`len` bytes at most) into UTF-16LE at `dst`; returns the code units written.
 * Runs of plain ASCII go four bytes at a time (one 64-bit store), so the 8 MB of a case's text cost little; a byte
 * that needs thought — an escape, a quote, a non-ASCII sequence — is taken one at a time.
 */
export function decodeJson(src: i32, len: i32, dst: i32): i32 {
  const QUOTEV: v128 = i8x16.splat(<i8>QUOTE);
  const BSV: v128 = i8x16.splat(<i8>BACKSLASH);
  let i: i32 = 0;
  let o: i32 = 0;
  while (i < len) {
    // Fast run: sixteen plain ASCII bytes, none a quote or a backslash, widened to sixteen code units.
    while (i + 16 <= len) {
      const v: v128 = v128.load(src + i);
      const special: i32 = i8x16.bitmask(v) | i8x16.bitmask(i8x16.eq(v, QUOTEV)) | i8x16.bitmask(i8x16.eq(v, BSV));
      if (special != 0) break;
      v128.store(dst + (o << 1), i16x8.extend_low_i8x16_u(v));
      v128.store(dst + (o << 1) + 16, i16x8.extend_high_i8x16_u(v));
      i += 16;
      o += 16;
    }
    // Four plain ASCII bytes, the run's tail.
    while (i + 4 <= len) {
      const v: u32 = load<u32>(src + i);
      if ((v & 0x80808080) != 0) break;
      const mq: u32 = v ^ 0x22222222;
      const mb: u32 = v ^ 0x5c5c5c5c;
      if (((mq - 0x01010101) & ~mq & 0x80808080) != 0) break;
      if (((mb - 0x01010101) & ~mb & 0x80808080) != 0) break;
      const w: u64 =
        <u64>(v & 0xff) |
        (<u64>(v & 0xff00) << 8) |
        (<u64>(v & 0xff0000) << 16) |
        (<u64>(v & 0xff000000) << 24);
      store<u64>(dst + (o << 1), w);
      i += 4;
      o += 4;
    }
    if (i >= len) break;
    const c: i32 = load<u8>(src + i);
    if (c == QUOTE) break;
    if (c == BACKSLASH) {
      const e: i32 = load<u8>(src + i + 1);
      i += 2;
      let u: i32 = -1;
      if (e == 110) u = 10;
      else if (e == 114) u = 13;
      else if (e == 116) u = 9;
      else if (e == 98) u = 8;
      else if (e == 102) u = 12;
      else if (e == QUOTE) u = QUOTE;
      else if (e == BACKSLASH) u = BACKSLASH;
      else if (e == 47) u = 47;
      else if (e == 117) {
        u = hex4(src + i);
        i += 4;
      }
      if (u >= 0) {
        store<u16>(dst + (o << 1), <u16>u);
        o++;
      }
      continue;
    }
    if (c < 0x80) {
      store<u16>(dst + (o << 1), <u16>c);
      o++;
      i++;
      continue;
    }
    // A UTF-8 sequence: 2, 3 or 4 bytes, the 4-byte ones a surrogate pair.
    let cp: i32 = 0;
    if ((c & 0xe0) == 0xc0) {
      cp = ((c & 0x1f) << 6) | (load<u8>(src + i + 1) & 0x3f);
      i += 2;
    } else if ((c & 0xf0) == 0xe0) {
      cp = ((c & 0x0f) << 12) | ((load<u8>(src + i + 1) & 0x3f) << 6) | (load<u8>(src + i + 2) & 0x3f);
      i += 3;
    } else {
      cp =
        ((c & 0x07) << 18) |
        ((load<u8>(src + i + 1) & 0x3f) << 12) |
        ((load<u8>(src + i + 2) & 0x3f) << 6) |
        (load<u8>(src + i + 3) & 0x3f);
      i += 4;
    }
    if (cp >= 0x10000) {
      cp -= 0x10000;
      store<u16>(dst + (o << 1), <u16>(0xd800 | (cp >> 10)));
      o++;
      store<u16>(dst + (o << 1), <u16>(0xdc00 | (cp & 0x3ff)));
      o++;
    } else {
      store<u16>(dst + (o << 1), <u16>cp);
      o++;
    }
  }
  return o;
}

/** Writes a \uXXXX escape (four lowercase hex digits) at p; returns p past it. */
function escapeUnit(p: i32, v: i32): i32 {
  store<u8>(p, BACKSLASH);
  store<u8>(p + 1, 117); // 'u'
  for (let i = 0; i < 4; i++) {
    const d: i32 = (v >> ((3 - i) << 2)) & 15;
    store<u8>(p + 2 + i, <u8>(d < 10 ? 48 + d : 87 + d));
  }
  return p + 6;
}

/**
 * Writes the JSON string body (no quotes) for the `units` UTF-16 code units at `src` into the bytes at `dst`; returns
 * the bytes written. The caller's room must be six bytes a unit at worst — only a control character takes six.
 */
export function escapeJson(src: i32, units: i32, dst: i32): i32 {
  const C20: v128 = i16x8.splat(0x20);
  const C80: v128 = i16x8.splat(0x80);
  const QV: v128 = i16x8.splat(<i16>QUOTE);
  const BV: v128 = i16x8.splat(<i16>BACKSLASH);
  let i: i32 = 0;
  let o: i32 = 0;
  while (i < units) {
    // Eight plain units at a time: none a control, a quote, a backslash or past ASCII, so each is its own byte.
    while (i + 8 <= units) {
      const v: v128 = v128.load(src + (i << 1));
      const special: v128 = v128.or(
        v128.or(i16x8.lt_u(v, C20), i16x8.ge_u(v, C80)),
        v128.or(i16x8.eq(v, QV), i16x8.eq(v, BV)),
      );
      if (i16x8.bitmask(special) != 0) break;
      store<u64>(dst + o, i64x2.extract_lane(i8x16.narrow_i16x8_u(v, v), 0));
      i += 8;
      o += 8;
    }
    if (i >= units) break;
    const c: i32 = load<u16>(src + (i << 1));
    if (c < 0x80) {
      i++;
      let e: i32 = 0;
      if (c == QUOTE) e = QUOTE;
      else if (c == BACKSLASH) e = BACKSLASH;
      else if (c == 10) e = 110;
      else if (c == 13) e = 114;
      else if (c == 9) e = 116;
      else if (c == 8) e = 98;
      else if (c == 12) e = 102;
      if (e != 0) {
        store<u8>(dst + o, BACKSLASH);
        store<u8>(dst + o + 1, <u8>e);
        o += 2;
      } else if (c < 0x20) {
        o = escapeUnit(dst + o, c) - dst;
      } else {
        store<u8>(dst + o, <u8>c);
        o++;
      }
      continue;
    }
    if (c < 0x800) {
      store<u8>(dst + o, <u8>(0xc0 | (c >> 6)));
      store<u8>(dst + o + 1, <u8>(0x80 | (c & 0x3f)));
      o += 2;
      i++;
      continue;
    }
    if (c >= 0xd800 && c <= 0xdbff) {
      const n: i32 = i + 1 < units ? load<u16>(src + ((i + 1) << 1)) : 0;
      if (n >= 0xdc00 && n <= 0xdfff) {
        const cp: i32 = 0x10000 + ((c - 0xd800) << 10) + (n - 0xdc00);
        store<u8>(dst + o, <u8>(0xf0 | (cp >> 18)));
        store<u8>(dst + o + 1, <u8>(0x80 | ((cp >> 12) & 0x3f)));
        store<u8>(dst + o + 2, <u8>(0x80 | ((cp >> 6) & 0x3f)));
        store<u8>(dst + o + 3, <u8>(0x80 | (cp & 0x3f)));
        o += 4;
        i += 2;
        continue;
      }
      o = escapeUnit(dst + o, c) - dst;
      i++;
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) {
      o = escapeUnit(dst + o, c) - dst;
      i++;
      continue;
    }
    store<u8>(dst + o, <u8>(0xe0 | (c >> 12)));
    store<u8>(dst + o + 1, <u8>(0x80 | ((c >> 6) & 0x3f)));
    store<u8>(dst + o + 2, <u8>(0x80 | (c & 0x3f)));
    o += 3;
    i++;
  }
  return o;
}
