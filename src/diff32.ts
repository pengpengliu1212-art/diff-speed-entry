// The search core with 32-bit trace cells: the same rows, cells and rule as diff.ts, for the texts whose line counts
// do not fit diff.ts's u16 cells (an 65535 or more). Only the cells differ; the rule is diff.ts's, cell for cell.

const UNDEF: i32 = -1;

export function diff32(aPtr: i32, bPtr: i32, an: i32, bn: i32, tracePtr: i32, outPtr: i32, maxCells: i32): i32 {
  let x: i32 = 0;
  while (load<i32>(aPtr + (x << 2)) == load<i32>(bPtr + (x << 2))) x++;
  store<i32>(tracePtr, x);
  if (x >= an && x >= bn) return 0;

  const max: i32 = an + bn;
  let base: i32 = 0;
  let d: i32 = 1;
  let kEnd: i32 = 0;
  let done: i32 = 0;
  let cap: i32 = maxCells;
  const limit: i32 = bn + 1;
  while (d <= max) {
    base += d;
    if (base + d + 1 > cap) {
      const need: i32 = tracePtr + ((base + d + 1) << 2);
      const have: i32 = memory.size() << 16;
      if (have < need) memory.grow((need - have + 65535) >> 16);
      cap = ((memory.size() << 16) - tracePtr) >> 2;
    }
    const rowPtr: i32 = tracePtr + (base << 2);
    const prevPtr: i32 = rowPtr - (d << 2);
    let maxX: i32 = 0;

    // k = -d
    {
      const px: i32 = load<i32>(prevPtr);
      if (px < 0 || px - 1 + d >= bn) {
        store<i32>(rowPtr, UNDEF);
      } else {
        let pA: i32 = aPtr + (px << 2);
        let pB: i32 = bPtr + ((px + d) << 2);
        let xx: i32 = px;
        while (load<i32>(pA) == load<i32>(pB)) {
          pA += 4;
          pB += 4;
          xx++;
        }
        store<i32>(rowPtr, xx);
        maxX = xx;
      }
    }

    // -d < k < d
    {
      let pPrev: i32 = prevPtr; // &prev[kk - 1]
      let pRow: i32 = rowPtr + 4; // &row[kk]
      let left: i32 = load<i32>(pPrev);
      let k: i32 = 2 - d;
      let kk: i32 = 1;
      const stop: i32 = d - 1;
      while (kk <= stop) {
        const right: i32 = load<i32>(pPrev + 4);
        let byDel: i32 = left + 1;
        if (<u32>left >= <u32>an) byDel = UNDEF;
        let byIns: i32 = right;
        if (right >= limit + k) byIns = UNDEF; // right is -1 (undefined) or a point; -1 stays undefined
        left = right;
        const xs: i32 = byDel >= byIns ? byDel : byIns;
        if (xs < 0) {
          store<i32>(pRow, UNDEF);
        } else {
          let pA: i32 = aPtr + (xs << 2);
          let pB: i32 = bPtr + ((xs - k) << 2);
          let xx: i32 = xs;
          while (load<i32>(pA) == load<i32>(pB)) {
            pA += 4;
            pB += 4;
            xx++;
          }
          store<i32>(pRow, xx);
          maxX = xx > maxX ? xx : maxX;
        }
        pPrev += 4;
        pRow += 4;
        k += 2;
        kk++;
      }
    }

    // k = d
    {
      const px: i32 = load<i32>(prevPtr + ((d - 1) << 2));
      if (px < 0 || px >= an) {
        store<i32>(rowPtr + (d << 2), UNDEF);
      } else {
        let xx: i32 = px + 1;
        let pA: i32 = aPtr + (xx << 2);
        let pB: i32 = bPtr + ((xx - d) << 2);
        while (load<i32>(pA) == load<i32>(pB)) {
          pA += 4;
          pB += 4;
          xx++;
        }
        store<i32>(rowPtr + (d << 2), xx);
        maxX = xx > maxX ? xx : maxX;
      }
    }

    // the first cell of this row to reach the ends of both texts ends the search
    if (maxX >= an) {
      let pRow: i32 = rowPtr;
      let k: i32 = -d;
      let kk: i32 = 0;
      while (kk <= d) {
        const v: i32 = load<i32>(pRow);
        if (v >= an && v - k >= bn) {
          kEnd = k;
          done = 1;
          break;
        }
        pRow += 4;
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
      pxd = load<i32>(tracePtr + ((prevBase + kk - 1) << 2));
      if (pxd >= 0 && pxd < an) byDel = pxd + 1;
    }
    let pxi: i32 = UNDEF;
    let byIns: i32 = UNDEF;
    if (kk < d) {
      pxi = load<i32>(tracePtr + ((prevBase + kk) << 2));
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
