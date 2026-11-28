// The search core, variant 8: the same rows, cells and rule as the reference, with the row's candidates computed four
// cells at a time in SIMD128. A cell's two candidates are its predecessor row's cells kk-1 and kk — adjacent values —
// so a row is a shifted vector and the max of two vectors: byDel = prev[kk-1] + 1 (a deletion), byIns = prev[kk] (an
// insertion), furthest = max(byDel, byIns), where an impossible candidate is -1, exactly the unsigned compares and the
// select the scalar core makes. The tie-break is the max itself: byDel >= byIns iff prev[kk-1] + 1 >= prev[kk]. Each
// lane's snake is still walked one line at a time, and the lanes are then stored as they are.
//
// The trace holds each cell's point as a u16 — the point plus one, so 0 is "no point" — which a case's line counts fit
// (fewer than 65535 lines between the common prefix and suffix; diff32.ts is the same core with 32-bit cells for the
// texts that do not). The vectors widen the u16s as they load them, so the narrow trace costs the row loop little, and
// it halves the bytes a run writes and pages in.

const UNDEF: i32 = -1;

export function diff(aPtr: i32, bPtr: i32, an: i32, bn: i32, tracePtr: i32, outPtr: i32, maxCells: i32): i32 {
  let x: i32 = 0;
  while (load<i32>(aPtr + (x << 2)) == load<i32>(bPtr + (x << 2))) x++;
  store<u16>(tracePtr, <u16>(x + 1));
  if (x >= an && x >= bn) return 0;

  const max: i32 = an + bn;
  const UND: v128 = i32x4.splat(UNDEF);
  const ONE: v128 = i32x4.splat(1);
  const AN: v128 = i32x4.splat(an);
  let STEP: v128 = i32x4.splat(0);
  STEP = i32x4.replace_lane(STEP, 1, 2);
  STEP = i32x4.replace_lane(STEP, 2, 4);
  STEP = i32x4.replace_lane(STEP, 3, 6);
  const EIGHT: v128 = i32x4.splat(8);
  let base: i32 = 0;
  let d: i32 = 1;
  let kEnd: i32 = 0;
  let done: i32 = 0;
  let cap: i32 = maxCells;
  const limit: i32 = bn + 1;
  while (d <= max) {
    base += d;
    if (base + d + 1 > cap) {
      // the trace's room is all the memory above it: ask for more rows, then take what the memory now holds
      const need: i32 = tracePtr + ((base + d + 1) << 1);
      const have: i32 = memory.size() << 16;
      if (have < need) memory.grow((need - have + 65535) >> 16);
      cap = ((memory.size() << 16) - tracePtr) >> 1;
    }
    const rowPtr: i32 = tracePtr + (base << 1);
    const prevPtr: i32 = rowPtr - (d << 1);
    let maxX: i32 = 0;

    // k = -d
    {
      const pv: i32 = load<u16>(prevPtr);
      const px: i32 = pv == 0 ? UNDEF : pv - 1;
      if (px < 0 || px - 1 + d >= bn) {
        store<u16>(rowPtr, 0);
      } else {
        let pA: i32 = aPtr + (px << 2);
        let pB: i32 = bPtr + ((px + d) << 2);
        let xx: i32 = px;
        while (load<i32>(pA) == load<i32>(pB)) {
          pA += 4;
          pB += 4;
          xx++;
        }
        store<u16>(rowPtr, <u16>(xx + 1));
        maxX = xx;
      }
    }

    // -d < k < d, four cells at a time while the row has four to give
    {
      let kk: i32 = 1;
      const stop: i32 = d - 1;
      let pPrev: i32 = prevPtr; // &prev[kk - 1]
      let pRow: i32 = rowPtr + 2; // &row[kk]
      let k: i32 = 2 - d;
      let limV: v128 = i32x4.add(i32x4.splat(limit + k), STEP);
      while (kk + 3 <= stop) {
        const vL: v128 = i32x4.sub(i32x4.extend_low_i16x8_u(v128.load(pPrev)), ONE);
        const vR: v128 = i32x4.sub(i32x4.extend_low_i16x8_u(v128.load(pPrev + 2)), ONE);
        const byDel: v128 = v128.bitselect(i32x4.add(vL, ONE), UND, i32x4.lt_u(vL, AN));
        const byIns: v128 = v128.bitselect(vR, UND, i32x4.lt_s(vR, limV));
        const xs: v128 = i32x4.max_s(byDel, byIns);
        // lane 0
        {
          const s: i32 = i32x4.extract_lane(xs, 0);
          if (s < 0) {
            store<u16>(pRow, 0);
          } else {
            let pA: i32 = aPtr + (s << 2);
            let pB: i32 = bPtr + ((s - k) << 2);
            let xx: i32 = s;
            while (load<i32>(pA) == load<i32>(pB)) {
              pA += 4;
              pB += 4;
              xx++;
            }
            store<u16>(pRow, <u16>(xx + 1));
            maxX = xx > maxX ? xx : maxX;
          }
        }
        // lane 1
        {
          const s: i32 = i32x4.extract_lane(xs, 1);
          if (s < 0) {
            store<u16>(pRow + 2, 0);
          } else {
            const kk2: i32 = k + 2;
            let pA: i32 = aPtr + (s << 2);
            let pB: i32 = bPtr + ((s - kk2) << 2);
            let xx: i32 = s;
            while (load<i32>(pA) == load<i32>(pB)) {
              pA += 4;
              pB += 4;
              xx++;
            }
            store<u16>(pRow + 2, <u16>(xx + 1));
            maxX = xx > maxX ? xx : maxX;
          }
        }
        // lane 2
        {
          const s: i32 = i32x4.extract_lane(xs, 2);
          if (s < 0) {
            store<u16>(pRow + 4, 0);
          } else {
            const kk2: i32 = k + 4;
            let pA: i32 = aPtr + (s << 2);
            let pB: i32 = bPtr + ((s - kk2) << 2);
            let xx: i32 = s;
            while (load<i32>(pA) == load<i32>(pB)) {
              pA += 4;
              pB += 4;
              xx++;
            }
            store<u16>(pRow + 4, <u16>(xx + 1));
            maxX = xx > maxX ? xx : maxX;
          }
        }
        // lane 3
        {
          const s: i32 = i32x4.extract_lane(xs, 3);
          if (s < 0) {
            store<u16>(pRow + 6, 0);
          } else {
            const kk2: i32 = k + 6;
            let pA: i32 = aPtr + (s << 2);
            let pB: i32 = bPtr + ((s - kk2) << 2);
            let xx: i32 = s;
            while (load<i32>(pA) == load<i32>(pB)) {
              pA += 4;
              pB += 4;
              xx++;
            }
            store<u16>(pRow + 6, <u16>(xx + 1));
            maxX = xx > maxX ? xx : maxX;
          }
        }
        limV = i32x4.add(limV, EIGHT);
        pPrev += 8;
        pRow += 8;
        k += 8;
        kk += 4;
      }
      // the cells a group of four did not cover
      const lv: i32 = load<u16>(pPrev);
      let left: i32 = lv == 0 ? UNDEF : lv - 1;
      while (kk <= stop) {
        const rv: i32 = load<u16>(pPrev + 2);
        const right: i32 = rv == 0 ? UNDEF : rv - 1;
        let byDel: i32 = left + 1;
        if (<u32>left >= <u32>an) byDel = UNDEF;
        let byIns: i32 = right;
        if (right >= limit + k) byIns = UNDEF;
        left = right;
        const xs: i32 = byDel >= byIns ? byDel : byIns;
        if (xs < 0) {
          store<u16>(pRow, 0);
        } else {
          let pA: i32 = aPtr + (xs << 2);
          let pB: i32 = bPtr + ((xs - k) << 2);
          let xx: i32 = xs;
          while (load<i32>(pA) == load<i32>(pB)) {
            pA += 4;
            pB += 4;
            xx++;
          }
          store<u16>(pRow, <u16>(xx + 1));
          maxX = xx > maxX ? xx : maxX;
        }
        pPrev += 2;
        pRow += 2;
        k += 2;
        kk++;
      }
    }

    // k = d
    {
      const pv: i32 = load<u16>(prevPtr + ((d - 1) << 1));
      const px: i32 = pv == 0 ? UNDEF : pv - 1;
      const last: i32 = rowPtr + (d << 1);
      if (px < 0 || px >= an) {
        store<u16>(last, 0);
      } else {
        let xx: i32 = px + 1;
        let pA: i32 = aPtr + (xx << 2);
        let pB: i32 = bPtr + ((xx - d) << 2);
        while (load<i32>(pA) == load<i32>(pB)) {
          pA += 4;
          pB += 4;
          xx++;
        }
        store<u16>(last, <u16>(xx + 1));
        maxX = xx > maxX ? xx : maxX;
      }
    }

    // the first cell of this row to reach the ends of both texts ends the search
    if (maxX >= an) {
      let pRow: i32 = rowPtr;
      let k: i32 = -d;
      let kk: i32 = 0;
      while (kk <= d) {
        const vv: i32 = load<u16>(pRow);
        const v: i32 = vv == 0 ? UNDEF : vv - 1;
        if (v >= an && v - k >= bn) {
          kEnd = k;
          done = 1;
          break;
        }
        pRow += 2;
        k += 2;
        kk++;
      }
    }
    if (done == 1) break;
    d++;
  }
  if (done == 0) return -3;

  // The replay: each cell's predecessor is the comparison its own step made.
  let r: i32 = 0;
  let k: i32 = kEnd;
  let rowBase: i32 = base;
  while (d > 0) {
    const prevBase: i32 = rowBase - d;
    const kk: i32 = (k + d) >> 1;
    let pxd: i32 = UNDEF;
    let byDel: i32 = UNDEF;
    if (kk > 0) {
      const v: i32 = load<u16>(tracePtr + ((prevBase + kk - 1) << 1));
      pxd = v == 0 ? UNDEF : v - 1;
      if (pxd >= 0 && pxd < an) byDel = pxd + 1;
    }
    let pxi: i32 = UNDEF;
    let byIns: i32 = UNDEF;
    if (kk < d) {
      const v: i32 = load<u16>(tracePtr + ((prevBase + kk) << 1));
      pxi = v == 0 ? UNDEF : v - 1;
      if (pxi >= 0 && pxi - 1 - k < bn) byIns = pxi;
    }
    const del: bool = byDel >= byIns;
    const xj: i32 = del ? pxd : pxi;
    const yj: i32 = del ? pxd - k + 1 : pxi - k - 1;
    let merged: bool = false;
    if (r > 0) {
      const q: i32 = outPtr + ((r - 1) << 4);
      const o: i32 = load<i32>(q);
      const p: i32 = load<i32>(q + 4);
      if (xj + (del ? 1 : 0) == o && yj + (del ? 0 : 1) == p) {
        if (del) {
          store<i32>(q, xj);
          store<i32>(q + 8, load<i32>(q + 8) + 1);
        } else {
          store<i32>(q + 4, yj);
          store<i32>(q + 12, load<i32>(q + 12) + 1);
        }
        merged = true;
      }
    }
    if (!merged) {
      const q: i32 = outPtr + (r << 4);
      store<i32>(q, xj);
      store<i32>(q + 4, yj);
      store<i32>(q + 8, del ? 1 : 0);
      store<i32>(q + 12, del ? 0 : 1);
      r++;
    }
    k += del ? -1 : 1;
    d--;
    rowBase = prevBase;
  }
  return r;
}
