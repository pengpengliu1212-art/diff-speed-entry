# diffspeed-entry

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/pengpengliu1212-art/diff-speed-entry/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/pengpengliu1212-art/diff-speed-entry/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

Bounty: [Diff two texts faster — diff-speed-01-run-20261126](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for **makefun-diff 1.0.0**, make.fun's own reference line diff, for the competition
`diff-speed-01-run-20261126` ("Diff two texts faster"). `solve.js` exports `run(input)`, which returns exactly the patch
string makefun-diff 1.0.0 returns for that case's `{ old, new }`; `main.ts` is the program the harness runs, which reads
every case of `/input/cases.json` and writes `/output/answers.json`.

The answer is byte-identical to the reference on every case tested (see `diffspeed-report.md`): the practice set, 400
cases drawn from the kit's own generator with 100 fresh seeds (100 cases of each ending shape), 1,860 hand-made pairs
(empty texts, no trailing newline, CRLF, lone surrogates, NUL bytes, quotes and backslashes, 5000-character lines,
duplicate-heavy texts), 25 cases built to be nothing but moved blocks or repeated runs grown and shrunk, 40,000 random
small pairs over an alphabet of escapes and non-ASCII, and the 32-bit core, checked on cases whose trimmed middle
spans 65,535 lines or more (D=9 to 1,986, plus the black-box red team's runaway repro, now answered in 35 ms).

## Round 4: native AVX2, with the wasm kept as the fallback

The whole answer — decode, split, hash, intern, search, replay, patch, JSON escape — also exists as a C++ N-API 8
module (`native/diffcore.cpp`), compiled `-O3 -mavx2 -mbmi -mbmi2 -mpopcnt`, stripped to 35 KB, and inlined into
`solve.js` as base64. It is written to a writable directory at first use (`os.tmpdir()`, then the answer directory,
then `/output`) and required from there; a CPU without AVX2+BMI2+POPCNT gets `usable:false`, an unloadable or
mis-answering module is dropped, and in every one of those cases the round-3 wasm module in `solve-wasm.js` answers
instead — same answers, no writable place needed. Measured on this machine: 0.327 s CPU against round 3's 0.342 s (own
work 0.125 s against 0.140 s). The search itself did not get faster (96.8 ms either way): with 0.004 snake steps a cell
its cost is two data-dependent loads, not arithmetic, and neither wider vectors nor native code touch that. See
`diffspeed-report.md`, round 4.


## How it works

The rule is the reference's, and the search reproduces it step for step: lines cut after every `\n`, the common prefix
kept, then the common suffix of what is left, and between them Myers's greedy search with make.fun's tie-break (the
candidate further into the old text wins, the deletion when both reach the same point), no edge pruning, every run of
equal lines followed as far as it goes. What differs is how the same script is found and written:

* **Neither JSON is ever a JavaScript string or object.** `main.ts` hands `cases.json`'s bytes to `solve.js`, which
  finds each case's `"old"`/`"new"` keys, copies one case's own bytes into the module (over one reused stretch, so a
  run pages in ~2 MB a case rather than the whole 8.5 MB file) and calls the module's `decodeJson` on the string body
  in place: the module unescapes it — `\"`, `\\`, `\n`, `\r`, `\t`, `\b`, `\f`, `\/`, `\uXXXX`, raw UTF-8, sixteen
  plain ASCII bytes a step — straight into UTF-16LE in its own memory, stopping at the closing quote. The patch is
  written as JSON the same way
  (`escapeJson`): `"`, `\` and the control characters escaped, the rest as UTF-8, a lone surrogate as `\udXXX`, which
  is what `JSON.stringify` writes. `main.ts` then only writes the array's framing and the pieces. `JSON.parse` of the
  same 8.5 MB costs ~25 ms of a run's CPU and `JSON.stringify` of the answers ~8 ms; both are gone, and so is the
  second copy of the texts that `JSON.parse`'s strings would need.
* **The whole answer is computed in wasm** (`src/solve.ts`, `src/diff.ts`, `src/diff32.ts`, `src/json.ts`, compiled
  with AssemblyScript and inlined into `solve.js` as base64 — the module is 8,248 bytes and imports nothing). One
  case's JSON is copied into the module at a time, over one reused stretch; `decodeJson` widens sixteen plain ASCII
  bytes per iteration into sixteen code units, and the rest byte by byte. Both texts then arrive as UTF-16LE bytes;
  the module finds the newlines eight lanes at a time, hashes each line from its own start with a 64-bit fold (four
  code units a multiply) and interns it to an int id (open addressing, each id's line kept as one packed word, an exact
  byte compare on every hit, so no line is ever built and no collision can change an answer), runs the search over int
  ids, and writes the patch — and the patch's JSON escaping — back as bytes. A line's bytes in the patch are copied
  inline, eight bytes a store.
* **The search is Myers's rows, four cells at a time in SIMD128** (`src/diff.ts`): row `d` holds the furthest old line
  count reached on each diagonal after its run of equal lines, two bytes a cell, `0` for the cell jsdiff leaves
  undefined. A cell's candidates are its predecessor row's adjacent cells, so the row is a shifted vector and a max —
  and the max is the reference's tie-break itself (`byDel >= byIns` exactly when `prev[kk-1] + 1 >= prev[kk]`), with
  an impossible candidate `-1` from an unsigned compare. Each lane's snake is still walked a line at a time, since a
  run of equal lines is data no vector can gather. A replay walks the rows back from the winning cell — each cell's
  predecessor is the comparison its own step made — and turns the path into change runs, which is all the patch needs.
  `src/diff32.ts` is the same core with four-byte cells, for texts with 65,535 or more lines between the common prefix
  and suffix.
* **No per-step allocation, no per-line string, no per-line map operation.** The reference builds an object per
  diagonal step, a string per line and a path component per run; here a case allocates one small Buffer (its escaped
  answer) and one view of the module's memory.

`main.ts` sets `--no-incremental-marking` (as the house baseline does) and `--no-liftoff`, so the wasm module is
compiled straight to optimized code instead of running the first case in V8's baseline compiler and tiering up.

## Measured

On the practice set (4 cases, ~8.5 MB of input, ~1.98 MB of answers), CPU time (user + system) of `node main.ts`,
medians of interleaved runs on this 4-core machine (node v24.22.1):

| entry | CPU time | vs baseline | net of the null control |
| --- | --- | --- | --- |
| do-nothing node entry (the null control) | 0.202 s | — | — |
| `baselines/makefun-diff` (house baseline, in the kit) | 1.740 s | 1.00x | 1.538 s |
| round 2's entry | 0.419 s | 4.2x | 0.258 s, 6.3x |
| round 3's entry (wasm, submitted) | 0.342 s | 5.1x | 0.140 s, 11.0x |
| this entry (native AVX2, wasm fallback) | 0.327 s | **5.3x** | 0.125 s, **12.3x** |

Read the numbers as this machine's: the null control moves between 0.166 s and 0.202 s across sessions, and the ratios
above were measured in one interleaved session (five rounds, first dropped). Where a run's own CPU goes, in-process
(round 4, timers compiled into a scratch build of the same source): the two texts decoded 15.0 ms, newline scan, hash
and intern 16.0 ms, the search 96.8 ms, the patch 2.3 ms, its JSON escaping 3.5 ms, the file's key scan 7.2 ms. The
search is 28.15 M cells at 3.4 ns a cell with 0.004 equal lines walked per cell — two data-dependent loads a cell, which
neither AVX2 nor native code makes cheaper. The kit's scorer answers `{passed: 1, cases_passed: 4, cases_total: 4}` on
the practice set, and two runs write the same `answers.json` byte for byte (sha256
`2009ac33d9bac5da22f5d97d0e39318ccd8efba1b2f37b4b6c18fa73f8120bb6`, the same file round 3 writes).


## Repository

    solve.js              the entry: run(input) and answersOf(cases.json bytes), native module inlined as base64
    solve-wasm.js         round 3's module and its shell: the fallback, wasm inlined as base64
    main.ts               the program the harness runs: cases.json's bytes in, answers.json out
    native/diffcore.cpp   the native core: JSON in and out, split/hash/intern, the search, the patch
    native/build.sh       g++ -O3 -mavx2 -mbmi -mbmi2 -mpopcnt -fPIC -shared, then strip
    src/solve.ts          the AssemblyScript source of the fallback module: split, intern, search, patch
    src/diff.ts           its search core, SIMD128 and u16 cells
    src/diff32.ts         the same core with 32-bit cells, for texts of 65,535 lines or more
    src/json.ts           the fallback's JSON in and out: decodeJson, escapeJson
    build.mjs             builds native/diffcore.node and inlines it into solve.js
    LICENSE               MIT
    diffspeed-report.md   build report: design, what was tried, verification, timings

`build.mjs` runs `native/build.sh` and base64s `native/diffcore.node` into the `NATIVE_B64` constant. The fallback's
wasm came from `asc src/solve.ts --outFile build/diff.wasm --optimize --noAssert --runtime stub --enable simd --use
abort=` (AssemblyScript 0.28, `npm i assemblyscript@0.28`) and is left as it is. Nothing is installed or fetched when
the entry runs.

MIT, see `LICENSE`.
