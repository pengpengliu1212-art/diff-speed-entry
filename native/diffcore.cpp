// diffspeed-entry4's native core: the whole per-case answer (decode the two JSON string bodies, split, hash and intern
// the lines, the search, the replay into regions, the patch and its JSON escape) as one N-API module.
//
// The rule is makefun-diff 1.0.0's, exactly as the reference states it, and every algorithm here is the one of
// src/diff.ts, src/diff32.ts, src/json.ts and src/solve.ts (the wasm build, kept as the fallback) — same cells, same
// rows, same delete-wins tie-break, same trace and replay, same u16/u32 trace choice. Only the machine differs: 32-byte
// AVX2 vectors (8 i32 lanes, widened from 16-bit cells), no sandbox, no bounds checks on the hot path.
//
// N-API only, NAPI_VERSION 8. A machine without AVX2+BMI2 gets `usable: false` and the JS side keeps to the wasm.

#define NAPI_VERSION 8
#include <node_api.h>
#include <immintrin.h>
#include <cstdint>
#include <cstring>
#include <cstdlib>
#include <cstdio>

// ---------------------------------------------------------------- allocation

static void* xalloc(size_t n) {
  void* p = malloc(n);
  if (p == nullptr) abort();
  return p;
}

static void* xrealloc(void* old, size_t n) {
  void* p = realloc(old, n);
  if (p == nullptr) abort();
  return p;
}

template <typename C>
struct Cells {
  C* p = nullptr;
  size_t cap = 0;
  void need(size_t n) {
    if (n <= cap) return;
    size_t c = cap ? cap : (1u << 20);
    while (c < n) c <<= 1;
    p = (C*)xrealloc(p, c * sizeof(C));
    cap = c;
  }
  void freeAll() {
    free(p);
    p = nullptr;
    cap = 0;
  }
};

template <typename T>
struct Arr {
  T* p = nullptr;
  size_t cap = 0;
  void need(size_t n) {
    if (n <= cap) return;
    size_t c = cap ? cap : 256;
    while (c < n) c <<= 1;
    p = (T*)xrealloc(p, c * sizeof(T));
    cap = c;
  }
  void freeAll() {
    free(p);
    p = nullptr;
    cap = 0;
  }
};

// ---------------------------------------------------------------- the search core (src/diff.ts, src/diff32.ts)

static const int32_t UNDEF = -1;

/** u16 trace cells: the point plus one, 0 for "no point"; i32 cells: the point, -1 for "no point". */
template <typename C>
struct CellTraits;
template <>
struct CellTraits<uint16_t> {
  static inline int32_t get(uint16_t v) { return v == 0 ? UNDEF : (int32_t)v - 1; }
  static inline uint16_t set(int32_t x) { return (uint16_t)(x + 1); }
  static inline __m256i load8(const uint16_t* p) { return _mm256_cvtepu16_epi32(_mm_loadu_si128((const __m128i*)p)); }
};
template <>
struct CellTraits<int32_t> {
  static inline int32_t get(int32_t v) { return v; }
  static inline int32_t set(int32_t x) { return x; }
  // load8 returns the stored value + 1, like the u16 trait (stored x+1 widened): the shared
  // interior loop subtracts one, so both cell types hand it the predecessor's x. (Red team H1:
  // returning the stored x here made the i32 interior one short on both candidates.)
  static inline __m256i load8(const int32_t* p) {
    return _mm256_add_epi32(_mm256_loadu_si256((const __m256i*)p), _mm256_set1_epi32(1));
  }
};

struct Region {
  int32_t o, p, del, ins;
};

/** One snake from (xj, yj): while the lines are equal, take both. */
static inline int32_t snake(const int32_t* a, const int32_t* b, int32_t x, int32_t k, int32_t* out) {
  const int32_t* pa = a + x;
  const int32_t* pb = b + (x - k);
  int32_t xx = x;
  while (*pa == *pb) {
    pa++;
    pb++;
    xx++;
  }
  *out = xx;
  return xx;
}

template <typename C>
static int32_t search(const int32_t* a, const int32_t* b, int32_t an, int32_t bn, Cells<C>& tr, Region* out) {
  int32_t x = 0;
  while (a[x] == b[x]) x++;
  tr.need(1);
  tr.p[0] = CellTraits<C>::set(x);
  if (x >= an && x >= bn) return 0;

  const int32_t mx = an + bn;
  const int32_t limit = bn + 1;
  const __m256i ONE = _mm256_set1_epi32(1);
  const __m256i NEG = _mm256_set1_epi32(-1);
  const __m256i ANM1 = _mm256_set1_epi32(an - 1);
  const __m256i STEP8 = _mm256_setr_epi32(0, 2, 4, 6, 8, 10, 12, 14);
  const __m256i SIXTEEN = _mm256_set1_epi32(16);
  int32_t base = 0, d = 1, kEnd = 0, done = 0;
  int32_t xx = 0;
  while (d <= mx) {
    base += d;
    tr.need((size_t)base + d + 1);
    C* row = tr.p + base;
    const C* prev = row - d;
    int32_t maxX = 0;

    // k = -d
    {
      const int32_t px = CellTraits<C>::get(prev[0]);
      if (px < 0 || px - 1 + d >= bn) {
        row[0] = CellTraits<C>::set(UNDEF);
      } else {
        snake(a, b, px, -d, &xx);
        row[0] = CellTraits<C>::set(xx);
        maxX = xx;
      }
    }

    // -d < k < d, eight cells at a time
    {
      int32_t kk = 1;
      const int32_t stop = d - 1;
      const C* pPrev = prev; // &prev[kk - 1]
      C* pRow = row + 1;     // &row[kk]
      int32_t k = 2 - d;
      __m256i limV = _mm256_add_epi32(_mm256_set1_epi32(limit + k), STEP8);
      while (kk + 7 <= stop) {
        const __m256i vL = _mm256_sub_epi32(CellTraits<C>::load8(pPrev), ONE);
        const __m256i vR = _mm256_sub_epi32(CellTraits<C>::load8(pPrev + 1), ONE);
        const __m256i okDel = _mm256_cmpeq_epi32(_mm256_min_epu32(vL, ANM1), vL); // vL < unsigned an
        const __m256i byDel = _mm256_blendv_epi8(NEG, _mm256_add_epi32(vL, ONE), okDel);
        const __m256i okIns = _mm256_cmpgt_epi32(limV, vR);
        const __m256i byIns = _mm256_blendv_epi8(NEG, vR, okIns);
        const __m256i xs = _mm256_max_epi32(byDel, byIns);
        int32_t s[8];
        _mm256_storeu_si256((__m256i*)s, xs);
        for (int j = 0; j < 8; j++) {
          const int32_t sj = s[j];
          if (sj < 0) {
            pRow[j] = CellTraits<C>::set(UNDEF);
          } else {
            snake(a, b, sj, k + 2 * j, &xx);
            pRow[j] = CellTraits<C>::set(xx);
            if (xx > maxX) maxX = xx;
          }
        }
        limV = _mm256_add_epi32(limV, SIXTEEN);
        pPrev += 8;
        pRow += 8;
        k += 16;
        kk += 8;
      }
      // the cells a group of eight did not cover
      int32_t left = CellTraits<C>::get(*pPrev);
      while (kk <= stop) {
        const int32_t right = CellTraits<C>::get(pPrev[1]);
        int32_t byDel = left + 1;
        if ((uint32_t)left >= (uint32_t)an) byDel = UNDEF;
        int32_t byIns = right;
        if (right >= limit + k) byIns = UNDEF;
        left = right;
        const int32_t xs = byDel >= byIns ? byDel : byIns;
        if (xs < 0) {
          pRow[0] = CellTraits<C>::set(UNDEF);
        } else {
          snake(a, b, xs, k, &xx);
          pRow[0] = CellTraits<C>::set(xx);
          if (xx > maxX) maxX = xx;
        }
        pPrev += 1;
        pRow += 1;
        k += 2;
        kk++;
      }
    }

    // k = d
    {
      const int32_t px = CellTraits<C>::get(prev[d - 1]);
      C* last = row + d;
      if (px < 0 || px >= an) {
        *last = CellTraits<C>::set(UNDEF);
      } else {
        snake(a, b, px + 1, d, &xx);
        *last = CellTraits<C>::set(xx);
        if (xx > maxX) maxX = xx;
      }
    }

    // the first cell of this row to reach the ends of both texts ends the search
    if (maxX >= an) {
      const C* pr = row;
      int32_t k = -d;
      for (int32_t j = 0; j <= d; j++) {
        const int32_t v = CellTraits<C>::get(pr[j]);
        if (v >= an && v - k >= bn) {
          kEnd = k;
          done = 1;
          break;
        }
        k += 2;
      }
    }
    if (done) break;
    d++;
  }
  if (!done) return -3;

  // the replay: each cell's predecessor is the comparison its own step made
  int32_t r = 0;
  int32_t k = kEnd;
  int32_t rowBase = base;
  while (d > 0) {
    const int32_t prevBase = rowBase - d;
    const int32_t kk = (k + d) >> 1;
    int32_t pxd = UNDEF, byDel = UNDEF;
    if (kk > 0) {
      pxd = CellTraits<C>::get(tr.p[prevBase + kk - 1]);
      if (pxd >= 0 && pxd < an) byDel = pxd + 1;
    }
    int32_t pxi = UNDEF, byIns = UNDEF;
    if (kk < d) {
      pxi = CellTraits<C>::get(tr.p[prevBase + kk]);
      if (pxi >= 0 && pxi - 1 - k < bn) byIns = pxi;
    }
    const bool del = byDel >= byIns;
    const int32_t xj = del ? pxd : pxi;
    const int32_t yj = del ? pxd - k + 1 : pxi - k - 1;
    bool merged = false;
    if (r > 0) {
      Region* q = out + (r - 1);
      if (xj + (del ? 1 : 0) == q->o && yj + (del ? 0 : 1) == q->p) {
        if (del) {
          q->o = xj;
          q->del++;
        } else {
          q->p = yj;
          q->ins++;
        }
        merged = true;
      }
    }
    if (!merged) {
      Region* q = out + r;
      q->o = xj;
      q->p = yj;
      q->del = del ? 1 : 0;
      q->ins = del ? 0 : 1;
      r++;
    }
    k += del ? -1 : 1;
    d--;
    rowBase = prevBase;
  }
  return r;
}

// ---------------------------------------------------------------- the line table (src/solve.ts)

static const uint64_t FNV_OFF = 0xcbf29ce484222325ULL;
static const uint64_t FNV_PRIME = 0x100000001b3ULL;

/** A line's hash: its code units, four per multiply (the same fold as hashUnits in solve.ts). */
static inline uint64_t hashUnits(const uint16_t* t, uint32_t s, uint32_t e) {
  uint64_t h = FNV_OFF;
  uint32_t i = s;
  while (i + 4 <= e) {
    uint64_t w;
    memcpy(&w, t + i, 8);
    h = (h ^ w) * FNV_PRIME;
    i += 4;
  }
  uint64_t tail = 0;
  while (i < e) {
    tail = (tail << 16) | t[i];
    i++;
  }
  h = (h ^ tail) * FNV_PRIME;
  return h >> 32 ^ h; // 32 bits are plenty for the table; the byte compare settles every hit
}

struct Ref {
  const uint16_t* p;
  uint32_t len;
  uint32_t h;
};

/** One id an equal line: open addressing, a byte compare on every hit, so no collision can change an answer. */
struct Interner {
  uint32_t* tab = nullptr;
  size_t capTab = 0;
  uint32_t mask = 0;
  Ref* refs = nullptr;
  size_t capRefs = 0;
  uint32_t n = 0;

  void init() {
    capTab = 1u << 12;
    tab = (uint32_t*)xalloc(capTab * 4);
    memset(tab, 0, capTab * 4);
    mask = (uint32_t)(capTab - 1);
    capRefs = 1u << 12;
    refs = (Ref*)xalloc(capRefs * sizeof(Ref));
  }
  void clear() {
    memset(tab, 0, capTab * 4);
    n = 0;
  }
  void freeAll() {
    free(tab);
    free(refs);
    tab = nullptr;
    refs = nullptr;
    capTab = capRefs = 0;
    n = 0;
  }
  void rehash() {
    const size_t nc = capTab * 2;
    uint32_t* nt = (uint32_t*)xalloc(nc * 4);
    memset(nt, 0, nc * 4);
    const uint32_t nm = (uint32_t)(nc - 1);
    for (uint32_t id = 0; id < n; id++) {
      uint32_t s = refs[id].h & nm;
      while (nt[s] != 0) s = (s + 1) & nm;
      nt[s] = id + 1;
    }
    free(tab);
    tab = nt;
    capTab = nc;
    mask = nm;
  }
  uint32_t intern(const uint16_t* p, uint32_t len, uint32_t h) {
    uint32_t s = h & mask;
    for (;;) {
      const uint32_t v = tab[s];
      if (v == 0) {
        const uint32_t id = n;
        if (n >= capRefs) {
          capRefs *= 2;
          refs = (Ref*)xrealloc(refs, capRefs * sizeof(Ref));
        }
        refs[id].p = p;
        refs[id].len = len;
        refs[id].h = h;
        n = id + 1;
        tab[s] = id + 1;
        if ((size_t)n * 2 > capTab) rehash();
        return id;
      }
      const Ref& r = refs[v - 1];
      if (r.len == len && (len == 0 || memcmp(r.p, p, (size_t)len * 2) == 0)) return v - 1;
      s = (s + 1) & mask;
    }
  }
};

struct Text {
  uint32_t* starts = nullptr;
  uint32_t* ids = nullptr;
  size_t cap = 0;
  uint32_t lines = 0;
};

/** One text's lines: their starts and their ids, scanned 32 units at a time for the newlines. */
static void splitText(const uint16_t* p, uint32_t units, Text& t, Interner& in) {
  t.lines = 0;
  t.cap = 64;
  t.starts = (uint32_t*)xalloc(t.cap * 4);
  t.ids = (uint32_t*)xalloc(t.cap * 4);
  t.starts[0] = 0;
  uint32_t line = 0, start = 0;
  uint32_t i = 0;
  const __m256i NL = _mm256_set1_epi16(10);
  while (i + 32 <= units) {
    const __m256i v0 = _mm256_loadu_si256((const __m256i*)(p + i));
    const __m256i v1 = _mm256_loadu_si256((const __m256i*)(p + i + 16));
    const uint64_t m = (uint64_t)(uint32_t)_mm256_movemask_epi8(_mm256_cmpeq_epi16(v0, NL)) |
                       ((uint64_t)(uint32_t)_mm256_movemask_epi8(_mm256_cmpeq_epi16(v1, NL)) << 32);
    uint64_t bits = _pext_u64(m, 0x5555555555555555ULL);
    if (bits == 0) {
      i += 32;
      continue;
    }
    while (bits) {
      const uint32_t at = i + (uint32_t)__builtin_ctzll(bits);
      bits &= bits - 1;
      if ((size_t)line + 2 > t.cap) {
        const size_t nc = t.cap * 2;
        t.starts = (uint32_t*)xrealloc(t.starts, nc * 4);
        t.ids = (uint32_t*)xrealloc(t.ids, nc * 4);
        t.cap = nc;
      }
      const uint32_t e = at + 1;
      t.starts[line + 1] = e;
      t.ids[line] = in.intern(p + start, e - start, (uint32_t)hashUnits(p, start, e));
      line++;
      start = e;
    }
    i += 32;
  }
  while (i < units) {
    if (p[i] == 10) {
      if ((size_t)line + 2 > t.cap) {
        const size_t nc = t.cap * 2;
        t.starts = (uint32_t*)xrealloc(t.starts, nc * 4);
        t.ids = (uint32_t*)xrealloc(t.ids, nc * 4);
        t.cap = nc;
      }
      const uint32_t e = i + 1;
      t.starts[line + 1] = e;
      t.ids[line] = in.intern(p + start, e - start, (uint32_t)hashUnits(p, start, e));
      line++;
      start = e;
    }
    i++;
  }
  if (start < units) {
    if ((size_t)line + 2 > t.cap) {
      const size_t nc = t.cap * 2;
      t.starts = (uint32_t*)xrealloc(t.starts, nc * 4);
      t.ids = (uint32_t*)xrealloc(t.ids, nc * 4);
      t.cap = nc;
    }
    t.starts[line + 1] = units;
    t.ids[line] = in.intern(p + start, units - start, (uint32_t)hashUnits(p, start, units));
    line++;
  }
  t.lines = line;
}

// ---------------------------------------------------------------- the patch's text (src/solve.ts writers, json.ts)

/** Writes `len` ASCII bytes of `src` at `p` as UTF-16 code units; returns the pointer past them. */
static inline uint16_t* ascii(uint16_t* p, const char* src, int len) {
  for (int i = 0; i < len; i++) p[i] = (uint16_t)(unsigned char)src[i];
  return p + len;
}

/** Writes a whole number at `p`; returns the pointer past it. */
static inline uint16_t* num(uint16_t* p, int32_t v) {
  if (v < 0) {
    *p++ = 45;
    v = -v;
  }
  if (v == 0) {
    *p = 48;
    return p + 1;
  }
  int digits = 1;
  int32_t t = v;
  while (t >= 10) {
    t /= 10;
    digits++;
  }
  uint16_t* q = p + digits;
  while (v > 0) {
    *--q = (uint16_t)(48 + v % 10);
    v /= 10;
  }
  return p + digits;
}

/** Writes one patch line: its op, the line's own units, and "\n%" when the line ended its text without a newline. */
static inline uint16_t* lineOf(uint16_t* out, int op, const uint32_t* starts, const uint16_t* text, uint32_t i,
                               uint32_t count, bool bare) {
  *out++ = (uint16_t)op;
  const uint32_t s = starts[i];
  const uint32_t len = starts[i + 1] - s;
  const uint16_t* q = text + s;
  if (len >= 8) {
    memcpy(out, q, (size_t)len * 2);
    out += len;
  } else {
    uint32_t k = 0;
    while (k + 4 <= len) {
      memcpy(out, q + k, 8);
      out += 4;
      k += 4;
    }
    if (k + 2 <= len) {
      memcpy(out, q + k, 4);
      out += 2;
      k += 2;
    }
    if (k < len) *out++ = q[k];
  }
  if (bare && i == count - 1) {
    *out++ = 10;
    *out++ = 37;
    *out++ = 10;
  }
  return out;
}

// ---------------------------------------------------------------- JSON out (src/json.ts escapeJson)

static const uint8_t QUOTE = 34;
static const uint8_t BACKSLASH = 92;

static inline uint8_t* escapeUnit(uint8_t* p, int32_t v) {
  *p++ = BACKSLASH;
  *p++ = 117;
  for (int i = 0; i < 4; i++) {
    const int d = (v >> ((3 - i) * 4)) & 15;
    *p++ = (uint8_t)(d < 10 ? 48 + d : 87 + d);
  }
  return p;
}

/** The JSON string body (no quotes) for `units` UTF-16 units at `src`, written at `dst`; six bytes a unit at worst. */
static int32_t escapeJson(const uint16_t* src, uint32_t units, uint8_t* dst) {
  const __m128i C20 = _mm_set1_epi16(0x20);
  const __m128i HIGH = _mm_set1_epi16((short)0xff80); // any unit >= 0x80
  const __m128i QV = _mm_set1_epi16(QUOTE);
  const __m128i BV = _mm_set1_epi16(BACKSLASH);
  uint32_t i = 0;
  size_t o = 0;
  while (i < units) {
    while (i + 8 <= units) {
      const __m128i v = _mm_loadu_si128((const __m128i*)(src + i));
      const __m128i lt = _mm_cmpgt_epi16(C20, v);                                   // v < 0x20
      const __m128i plain = _mm_cmpeq_epi16(_mm_and_si128(v, HIGH), _mm_setzero_si128()); // v < 0x80
      const __m128i sp = _mm_or_si128(_mm_or_si128(lt, _mm_andnot_si128(plain, _mm_set1_epi16(-1))),
                                      _mm_or_si128(_mm_cmpeq_epi16(v, QV), _mm_cmpeq_epi16(v, BV)));
      if (_mm_movemask_epi8(sp) != 0) break;
      const __m128i b = _mm_packus_epi16(v, v);
      _mm_storel_epi64((__m128i*)(dst + o), b);
      i += 8;
      o += 8;
    }
    if (i >= units) break;
    const int32_t c = src[i];
    if (c < 0x80) {
      i++;
      int e = 0;
      if (c == QUOTE) e = QUOTE;
      else if (c == BACKSLASH) e = BACKSLASH;
      else if (c == 10) e = 110;
      else if (c == 13) e = 114;
      else if (c == 9) e = 116;
      else if (c == 8) e = 98;
      else if (c == 12) e = 102;
      if (e != 0) {
        dst[o++] = BACKSLASH;
        dst[o++] = (uint8_t)e;
      } else if (c < 0x20) {
        o = (size_t)(escapeUnit(dst + o, c) - dst);
      } else {
        dst[o++] = (uint8_t)c;
      }
      continue;
    }
    if (c < 0x800) {
      dst[o++] = (uint8_t)(0xc0 | (c >> 6));
      dst[o++] = (uint8_t)(0x80 | (c & 0x3f));
      i++;
      continue;
    }
    if (c >= 0xd800 && c <= 0xdbff) {
      const int32_t n = i + 1 < units ? src[i + 1] : 0;
      if (n >= 0xdc00 && n <= 0xdfff) {
        const int32_t cp = 0x10000 + ((c - 0xd800) << 10) + (n - 0xdc00);
        dst[o++] = (uint8_t)(0xf0 | (cp >> 18));
        dst[o++] = (uint8_t)(0x80 | ((cp >> 12) & 0x3f));
        dst[o++] = (uint8_t)(0x80 | ((cp >> 6) & 0x3f));
        dst[o++] = (uint8_t)(0x80 | (cp & 0x3f));
        i += 2;
        continue;
      }
      o = (size_t)(escapeUnit(dst + o, c) - dst);
      i++;
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) {
      o = (size_t)(escapeUnit(dst + o, c) - dst);
      i++;
      continue;
    }
    dst[o++] = (uint8_t)(0xe0 | (c >> 12));
    dst[o++] = (uint8_t)(0x80 | ((c >> 6) & 0x3f));
    dst[o++] = (uint8_t)(0x80 | (c & 0x3f));
    i++;
  }
  return (int32_t)o;
}

// ---------------------------------------------------------------- JSON in (src/json.ts decodeJson)

static inline int32_t hex4(const uint8_t* p) {
  int32_t v = 0;
  for (int i = 0; i < 4; i++) {
    const int32_t c = p[i];
    int32_t d = 0;
    if (c >= 48 && c <= 57) d = c - 48;
    else if (c >= 97 && c <= 102) d = c - 87;
    else if (c >= 65 && c <= 70) d = c - 55;
    v = (v << 4) | d;
  }
  return v;
}

/** Decodes the JSON string body at `src` (`len` bytes at most) into UTF-16 at `dst`; returns the units written. */
static uint32_t decodeJson(const uint8_t* src, int64_t len, uint16_t* dst) {
  const __m256i Q = _mm256_set1_epi8((char)QUOTE);
  const __m256i B = _mm256_set1_epi8((char)BACKSLASH);
  int64_t i = 0;
  size_t o = 0;
  while (i < len) {
    while (i + 32 <= len) {
      const __m256i v = _mm256_loadu_si256((const __m256i*)(src + i));
      // >= 0x80 is the sign bit; quote and backslash are compared byte for byte
      const __m256i bad = _mm256_or_si256(_mm256_or_si256(v, _mm256_cmpeq_epi8(v, Q)), _mm256_cmpeq_epi8(v, B));
      if (_mm256_movemask_epi8(bad) != 0) break;
      const __m128i lo = _mm256_castsi256_si128(v);
      const __m128i hi = _mm256_extracti128_si256(v, 1);
      _mm256_storeu_si256((__m256i*)(dst + o), _mm256_cvtepu8_epi16(lo));
      _mm256_storeu_si256((__m256i*)(dst + o + 16), _mm256_cvtepu8_epi16(hi));
      i += 32;
      o += 32;
    }
    while (i + 8 <= len) {
      uint64_t w;
      memcpy(&w, src + i, 8);
      if (w & 0x8080808080808080ULL) break;
      const uint64_t mq = w ^ 0x2222222222222222ULL;
      const uint64_t mb = w ^ 0x5c5c5c5c5c5c5c5cULL;
      if (((mq - 0x0101010101010101ULL) & ~mq & 0x8080808080808080ULL) != 0) break;
      if (((mb - 0x0101010101010101ULL) & ~mb & 0x8080808080808080ULL) != 0) break;
      const __m128i v = _mm_loadl_epi64((const __m128i*)(src + i));
      _mm_storeu_si128((__m128i*)(dst + o), _mm_cvtepu8_epi16(v));
      i += 8;
      o += 8;
    }
    if (i >= len) break;
    const int32_t c = src[i];
    if (c == QUOTE) break;
    if (c == BACKSLASH) {
      const int32_t e = src[i + 1];
      i += 2;
      int32_t u = -1;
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
      if (u >= 0) dst[o++] = (uint16_t)u;
      continue;
    }
    if (c < 0x80) {
      dst[o++] = (uint16_t)c;
      i++;
      continue;
    }
    int32_t cp = 0;
    if ((c & 0xe0) == 0xc0) {
      cp = ((c & 0x1f) << 6) | (src[i + 1] & 0x3f);
      i += 2;
    } else if ((c & 0xf0) == 0xe0) {
      cp = ((c & 0x0f) << 12) | ((src[i + 1] & 0x3f) << 6) | (src[i + 2] & 0x3f);
      i += 3;
    } else {
      cp = ((c & 0x07) << 18) | ((src[i + 1] & 0x3f) << 12) | ((src[i + 2] & 0x3f) << 6) | (src[i + 3] & 0x3f);
      i += 4;
    }
    if (cp >= 0x10000) {
      cp -= 0x10000;
      dst[o++] = (uint16_t)(0xd800 | (cp >> 10));
      dst[o++] = (uint16_t)(0xdc00 | (cp & 0x3ff));
    } else {
      dst[o++] = (uint16_t)cp;
    }
  }
  return (uint32_t)o;
}

// ---------------------------------------------------------------- one case's whole answer

struct Workspace {
  Interner in;
  Text ta, tb;
  Cells<uint16_t> tr16;
  Cells<int32_t> tr32;
  Arr<int32_t> aIds, bIds;
  Arr<Region> regs;
  Arr<uint16_t> oldText, newText, patch;
  Arr<uint8_t> esc;
};

/** Grows `b` to `need` and returns its pointer. */
template <typename T>
static T* fit(Arr<T>& b, size_t need) {
  if (need > b.cap) {
    size_t c = b.cap ? b.cap : 1024;
    while (c < need) c <<= 1;
    b.p = (T*)xrealloc(b.p, c * sizeof(T));
    b.cap = c;
  }
  return b.p;
}

/** make.fun's patch of the two texts (UTF-16 units), as UTF-16 units; returns its length in units, or -3. */
static int64_t solveCase(const uint16_t* oldText, uint32_t oldUnits, const uint16_t* newText, uint32_t newUnits,
                         Arr<uint16_t>& patch, Workspace& w) {
  w.in.clear();
  splitText(oldText, oldUnits, w.ta, w.in);
  splitText(newText, newUnits, w.tb, w.in);
  const uint32_t n = w.ta.lines, m = w.tb.lines;

  uint32_t prefix = 0;
  while (prefix < n && prefix < m && w.ta.ids[prefix] == w.tb.ids[prefix]) prefix++;
  uint32_t suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix &&
         w.ta.ids[n - 1 - suffix] == w.tb.ids[m - 1 - suffix])
    suffix++;
  const int32_t an = (int32_t)(n - prefix - suffix);
  const int32_t bn = (int32_t)(m - prefix - suffix);

  // the ids the core walks, with the two sentinels one past each end
  fit(w.aIds, (size_t)an + 2);
  fit(w.bIds, (size_t)bn + 2);
  memcpy(w.aIds.p, w.ta.ids + prefix, (size_t)an * 4);
  memcpy(w.bIds.p, w.tb.ids + prefix, (size_t)bn * 4);
  w.aIds.p[an] = -1;
  w.bIds.p[bn] = -2;
  fit(w.regs, (size_t)an + bn + 2);

  int32_t r = 0;
  if (an > 0 && bn > 0) {
    r = an < 65535 ? search<uint16_t>(w.aIds.p, w.bIds.p, an, bn, w.tr16, w.regs.p)
                   : search<int32_t>(w.aIds.p, w.bIds.p, an, bn, w.tr32, w.regs.p);
    if (r < 0) return -3;
    if (prefix > 0) {
      for (int32_t k = 0; k < r; k++) {
        w.regs.p[k].o += (int32_t)prefix;
        w.regs.p[k].p += (int32_t)prefix;
      }
    }
  } else if (an > 0 || bn > 0) {
    w.regs.p[0].o = (int32_t)prefix;
    w.regs.p[0].p = (int32_t)prefix;
    w.regs.p[0].del = an;
    w.regs.p[0].ins = bn;
    r = 1;
  }

  // the patch: a header, then the hunks: change runs at most 2 * 3 kept lines apart share one
  int32_t hunks = 0, deleted = 0, inserted = 0;
  for (int32_t i = 0; i < r; i++) {
    const Region* c = w.regs.p + (r - 1 - i);
    deleted += c->del;
    inserted += c->ins;
    if (i == 0) hunks++;
    else {
      const Region* q = w.regs.p + (r - i);
      if (c->o - (q->o + q->del) > 6) hunks++;
    }
  }

  // the patch's room, exactly: a header line, then each output line is its datum's units plus its op and newline
  fit(patch, (size_t)2 * (oldUnits + newUnits) + 2 * ((size_t)n + m + 8) + 512);
  uint16_t* out = patch.p;
  out = ascii(out, "makefun-diff/1 old=", 19);
  out = num(out, (int32_t)n);
  out = ascii(out, " new=", 5);
  out = num(out, (int32_t)m);
  out = ascii(out, " hunks=", 7);
  out = num(out, hunks);
  out = ascii(out, " deleted=", 9);
  out = num(out, deleted);
  out = ascii(out, " inserted=", 10);
  out = num(out, inserted);
  *out++ = 10;

  const bool bareOld = oldUnits > 0 && oldText[oldUnits - 1] != 10;
  const bool bareNew = newUnits > 0 && newText[newUnits - 1] != 10;
  int32_t i = 0;
  while (i < r) {
    const int32_t from = i;
    int32_t to = i + 1;
    while (to < r) {
      const Region* c = w.regs.p + (r - 1 - to);
      const Region* pre = w.regs.p + (r - to);
      if (c->o - (pre->o + pre->del) > 6) break;
      to++;
    }
    const Region* first = w.regs.p + (r - 1 - from);
    const Region* last = w.regs.p + (r - 1 - (to - 1));
    const int32_t fo = first->o, fp = first->p;
    const int32_t lo = last->o, lp = last->p;
    const int32_t oldStart = fo > 3 ? fo - 3 : 0;
    const int32_t newStart = fp - (fo - oldStart);
    int32_t after = (int32_t)n - (lo + last->del);
    if (after > 3) after = 3;
    const int32_t oldEnd = lo + last->del + after;
    const int32_t newEnd = lp + last->ins + after;
    *out++ = 64;
    *out++ = 32;
    out = num(out, oldStart + 1);
    *out++ = 32;
    out = num(out, oldEnd - oldStart);
    *out++ = 32;
    out = num(out, newStart + 1);
    *out++ = 32;
    out = num(out, newEnd - newStart);
    *out++ = 10;

    int32_t at = oldStart;
    for (int32_t j = from; j < to; j++) {
      const Region* c = w.regs.p + (r - 1 - j);
      while (at < c->o) out = lineOf(out, 61, w.ta.starts, oldText, (uint32_t)at++, n, bareOld);
      for (int32_t k = 0; k < c->del; k++) out = lineOf(out, 45, w.ta.starts, oldText, (uint32_t)(c->o + k), n, bareOld);
      for (int32_t k = 0; k < c->ins; k++) out = lineOf(out, 43, w.tb.starts, newText, (uint32_t)(c->p + k), m, bareNew);
      at = c->o + c->del;
    }
    while (at < oldEnd) out = lineOf(out, 61, w.ta.starts, oldText, (uint32_t)at++, n, bareOld);
    i = to;
  }
  return out - patch.p;
}

/** growable UTF-8 output */
struct Bytes {
  uint8_t* p = nullptr;
  size_t len = 0, cap = 0;
  void need(size_t n) {
    if (n <= cap) return;
    size_t c = cap ? cap : (1u << 16);
    while (c < n) c <<= 1;
    p = (uint8_t*)xrealloc(p, c);
    cap = c;
  }
  void put(const void* s, size_t n) {
    need(len + n);
    memcpy(p + len, s, n);
    len += n;
  }
  void putc(uint8_t c) {
    need(len + 1);
    p[len++] = c;
  }
};

// ---------------------------------------------------------------- the cases.json scanner (solve.js's spans)

static bool bodyAt(const uint8_t* json, int64_t p, int64_t end, int64_t* out) {
  while (p < end) {
    const uint8_t ch = json[p];
    if (ch != 32 && ch != 9 && ch != 10 && ch != 13) break;
    p++;
  }
  if (p >= end || json[p] != ':') return false;
  p++;
  while (p < end) {
    const uint8_t ch = json[p];
    if (ch != 32 && ch != 9 && ch != 10 && ch != 13) break;
    p++;
  }
  if (p >= end || json[p] != QUOTE) return false;
  *out = p + 1;
  return true;
}

struct Spans {
  int64_t* v = nullptr;
  int64_t n = 0, cap = 0;
  void push(int64_t x) {
    if (n == cap) {
      cap = cap ? cap * 2 : 16;
      v = (int64_t*)xrealloc(v, cap * 8);
    }
    v[n++] = x;
  }
};

// ---------------------------------------------------------------- N-API

static bool gUsable = false;

static bool cpuHasAvx2() {
  __builtin_cpu_init();
  return __builtin_cpu_supports("avx2") && __builtin_cpu_supports("bmi2") && __builtin_cpu_supports("popcnt");
}

static napi_value throwErr(napi_env env, const char* msg) {
  napi_throw_error(env, nullptr, msg);
  return nullptr;
}

/**
 * answersOf(casesJson: Buffer) -> Buffer | null. The JSON array of the cases' answers, or null when the file's shape
 * is not the one this scanner reads (the JS side then reads it as JSON).
 */
static napi_value AnswersOf(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  bool isbuf = false;
  napi_is_buffer(env, argv[0], &isbuf);
  if (!isbuf) return throwErr(env, "diffspeed: answersOf wants a Buffer");
  void* data = nullptr;
  size_t fileLen = 0;
  napi_get_buffer_info(env, argv[0], &data, &fileLen);
  const uint8_t* json = (const uint8_t*)data;
  const int64_t end = (int64_t)fileLen;

  Spans olds, news;
  int64_t p = 0;
  while (p + 5 <= end) {
    const uint8_t* hit = (const uint8_t*)memmem(json + p, (size_t)(end - p), "\"old\"", 5);
    if (hit == nullptr) break;
    int64_t at = hit - json;
    int64_t body = -1;
    bodyAt(json, at + 5, end, &body);
    olds.push(body);
    p = at + 5;
  }
  p = 0;
  while (p + 5 <= end) {
    const uint8_t* hit = (const uint8_t*)memmem(json + p, (size_t)(end - p), "\"new\"", 5);
    if (hit == nullptr) break;
    int64_t at = hit - json;
    int64_t body = -1;
    bodyAt(json, at + 5, end, &body);
    news.push(body);
    p = at + 5;
  }
  bool handled = olds.n == news.n;
  for (int64_t k = 0; handled && k < olds.n; k++) handled = olds.v[k] >= 0 && news.v[k] >= 0;
  if (handled && olds.n == 0 && end > 2) handled = false;
  if (!handled) {
    free(olds.v);
    free(news.v);
    napi_value nul;
    napi_get_null(env, &nul);
    return nul;
  }

  Workspace w;
  w.in.init();
  Bytes ans;
  ans.putc('[');

  // the decoded texts, worst case two bytes of UTF-16 per JSON byte
  size_t oldCap = 1 << 20, newCap = 1 << 20;
  w.oldText.p = (uint16_t*)xalloc(oldCap * 2);
  w.oldText.cap = oldCap;
  w.newText.p = (uint16_t*)xalloc(newCap * 2);
  w.newText.cap = newCap;

  for (int64_t k = 0; k < olds.n; k++) {
    const int64_t to = k + 1 < olds.n ? olds.v[k + 1] : end;
    // one text is at most the bytes between its body and the next case's
    const size_t needOld = (size_t)(to - olds.v[k]) + 8;
    const size_t needNew = (size_t)(to - news.v[k]) + 8;
    if (needOld > w.oldText.cap) {
      while (w.oldText.cap < needOld) w.oldText.cap *= 2;
      w.oldText.p = (uint16_t*)xrealloc(w.oldText.p, w.oldText.cap * 2);
    }
    if (needNew > w.newText.cap) {
      while (w.newText.cap < needNew) w.newText.cap *= 2;
      w.newText.p = (uint16_t*)xrealloc(w.newText.p, w.newText.cap * 2);
    }
    const uint32_t oldUnits = decodeJson(json + olds.v[k], to - olds.v[k], w.oldText.p);
    const uint32_t newUnits = decodeJson(json + news.v[k], to - news.v[k], w.newText.p);
    const int64_t len = solveCase(w.oldText.p, oldUnits, w.newText.p, newUnits, w.patch, w);
    if (len < 0) return throwErr(env, "diffspeed: the core could not answer");
    if (k > 0) ans.putc(',');
    ans.putc('"');
    ans.need(ans.len + (size_t)len * 3 + 8);
    const int32_t esc = escapeJson(w.patch.p, (uint32_t)len, ans.p + ans.len);
    ans.len += (size_t)esc;
    ans.putc('"');
  }
  ans.putc(']');

  free(olds.v);
  free(news.v);
  w.in.freeAll();
  free(w.ta.starts);
  free(w.ta.ids);
  free(w.tb.starts);
  free(w.tb.ids);
  w.tr16.freeAll();
  w.tr32.freeAll();
  free(w.aIds.p);
  free(w.bIds.p);
  free(w.regs.p);
  free(w.oldText.p);
  free(w.newText.p);
  free(w.patch.p);

  napi_value out;
  napi_create_buffer_copy(env, ans.len, ans.p, nullptr, &out);
  free(ans.p);
  return out;
}

/** solvePair(oldUtf16: Buffer, newUtf16: Buffer) -> Buffer (the patch, UTF-16LE). */
static napi_value SolvePair(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  void* a = nullptr;
  void* b = nullptr;
  size_t an = 0, bn = 0;
  napi_get_buffer_info(env, argv[0], &a, &an);
  napi_get_buffer_info(env, argv[1], &b, &bn);
  static Workspace w;
  static bool init = false;
  if (!init) {
    w.in.init();
    init = true;
  }
  const int64_t len = solveCase((const uint16_t*)a, (uint32_t)(an / 2), (const uint16_t*)b, (uint32_t)(bn / 2), w.patch, w);
  if (len < 0) return throwErr(env, "diffspeed: the core could not answer");
  napi_value out;
  napi_create_buffer_copy(env, (size_t)len * 2, w.patch.p, nullptr, &out);
  return out;
}

NAPI_MODULE_INIT() {
  gUsable = cpuHasAvx2();
  napi_value v;
  napi_get_boolean(env, gUsable, &v);
  napi_set_named_property(env, exports, "usable", v);
  napi_create_int32(env, NAPI_VERSION, &v);
  napi_set_named_property(env, exports, "napiVersion", v);
  napi_value fn;
  napi_create_function(env, "answersOf", NAPI_AUTO_LENGTH, AnswersOf, nullptr, &fn);
  napi_set_named_property(env, exports, "answersOf", fn);
  napi_create_function(env, "solvePair", NAPI_AUTO_LENGTH, SolvePair, nullptr, &fn);
  napi_set_named_property(env, exports, "solvePair", fn);
  return exports;
}
