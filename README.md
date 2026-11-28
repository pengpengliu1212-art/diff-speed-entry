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
small pairs over an alphabet of escapes and non-ASCII, and four 66,000-70,000-line texts that force the 32-bit core.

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
| do-nothing node entry (the null control) | 0.162 s | — | — |
| `baselines/makefun-diff` (house baseline, in the kit) | 1.775 s | 1.00x | 1.613 s |
| round 2's entry (the submitted one) | 0.419 s | 4.2x | 0.258 s, 6.3x |
| this entry | 0.344 s | **5.2x** | 0.179 s, **9.0x** |

Wall clock runs a little below the CPU time (the interpreter's own helper threads count in CPU): this entry's median
wall time is 0.317 s. Where a run's own CPU goes (in-process, one cold pass, medians): the case's bytes copied in and
decoded 0.020 s, split/hash/intern 0.025 s, the search 0.099 s, the patch 0.005 s, its JSON escaping 0.007 s, the
output pieces 0.003 s. The kit's scorer answers `{passed: 1, cases_passed: 4, cases_total: 4}` on the practice set, and
two runs write the same `answers.json` byte for byte (sha256 `2009ac33d9bac5da22f5d97d0e39318ccd8efba1b2f37b4b6c18fa73f8120bb6`).


## Repository

    solve.js        the entry: run(input) and answersOf(cases.json bytes), with the wasm module inlined as base64
    main.ts         the program the harness runs: cases.json's bytes in, answers.json out
    src/solve.ts    the AssemblyScript source of the module: split, intern, search, patch
    src/diff.ts     the search core, SIMD128 and u16 cells (AssemblyScript), imported by src/solve.ts
    src/diff32.ts   the same core with 32-bit cells, for texts of 65,535 lines or more
    src/json.ts     the JSON in and out of the module: decodeJson, escapeJson
    build.mjs       compiles src/solve.ts and inlines the module into solve.js
    LICENSE         MIT
    diffspeed-report.md   build report: design, what was tried, verification, timings

`build.mjs` runs `asc src/solve.ts --outFile build/diff.wasm --optimize --noAssert --runtime stub --enable simd --use
abort=` (AssemblyScript 0.28, `npm i assemblyscript@0.28`) and base64s the module into the `WASM_B64` constant. Nothing
is installed or fetched when the entry runs.

MIT, see `LICENSE`.
