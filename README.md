# diffspeed-entry

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/pengpengliu1212-art/diff-speed-entry/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/pengpengliu1212-art/diff-speed-entry/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

Bounty: [Diff two texts faster — diff-speed-01-run-20261126](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for **makefun-diff 1.0.0**, make.fun's own reference line diff, for the competition
`diff-speed-01-run-20261126` ("Diff two texts faster"). `solve.js` exports `run(input)`, which returns exactly the patch
string makefun-diff 1.0.0 returns for that case's `{ old, new }`; `main.ts` is the program the harness runs, which reads
every case of `/input/cases.json` and writes `/output/answers.json`.

The answer is byte-identical to the reference on every case tested (see `diffspeed-report.md`): the practice set, 268
cases drawn from the kit's own generator with fresh seeds, 1,860 hand-made pairs (empty texts, no trailing newline,
CRLF, lone surrogates, NUL bytes, quotes and backslashes, 5000-character lines, duplicate-heavy texts), 25 cases built
to be nothing but moved blocks or repeated runs grown and shrunk, and 20,000 random small pairs.

## How it works

The rule is the reference's, and the search reproduces it step for step: lines cut after every `\n`, the common prefix
kept, then the common suffix of what is left, and between them Myers's greedy search with make.fun's tie-break (the
candidate further into the old text wins, the deletion when both reach the same point), no edge pruning, every run of
equal lines followed as far as it goes. What differs is how the same script is found and written:

* **Neither JSON is ever a JavaScript string or object.** `main.ts` hands `cases.json`'s bytes to `solve.js`, which
  scans them for each case's `"old"`/`"new"` keys and calls the module's `decodeJson` on the string body in place: the
  module unescapes it — `\"`, `\\`, `\n`, `\r`, `\t`, `\b`, `\f`, `\/`, `\uXXXX`, raw UTF-8, four ASCII bytes a step —
  straight into UTF-16LE in its own memory, stopping at the closing quote. The patch is written as JSON the same way
  (`escapeJson`): `"`, `\` and the control characters escaped, the rest as UTF-8, a lone surrogate as `\udXXX`, which
  is what `JSON.stringify` writes. `main.ts` then only writes the array's framing and the pieces. `JSON.parse` of the
  same 8.5 MB costs ~25 ms of a run's CPU and `JSON.stringify` of the answers ~8 ms; both are gone, and so is the
  second copy of the texts that `JSON.parse`'s strings would need.
* **The whole answer is computed in wasm** (`src/solve.ts`, `src/diff.ts`, `src/json.ts`, compiled with AssemblyScript
  and inlined into `solve.js` as base64 — the module is 5,721 bytes and imports nothing). Both texts arrive as UTF-16LE
  bytes; the module splits them into line starts as it scans, hashes and interns each line to an int id in one pass
  (FNV-1a hash, open addressing, an exact byte compare on every hit, so no line is ever built and no collision can
  change an answer), runs the search over int ids, and writes the patch — and the patch's JSON escaping — back as
  bytes. A line's bytes in the patch are a `memory.copy` of that line's slice of the input.
* **The search is Myers's rows, kept as ints** (`src/diff.ts`): row `d` holds the furthest old line count reached on
  each diagonal after its run of equal lines, four bytes a cell, `-1` for the cell jsdiff leaves undefined. A
  candidate that is not a candidate is an unsigned compare rather than a branch, cells are stepped with pointers, the
  snake is walked on pointers rather than on indices recomputed from one another, and the end test runs once a row
  (gated on the row's furthest old line) instead of once a cell. A replay walks the rows back from the winning cell —
  each cell's predecessor is the comparison its own step made — and turns the path into change runs, which is all the
  patch needs.
* **No per-step allocation, no per-line string, no per-line map operation.** The reference builds an object per
  diagonal step, a string per line and a path component per run; here a case allocates one small Buffer (its escaped
  answer) and one view of the module's memory.

`main.ts` sets `--no-incremental-marking` (as the house baseline does) and `--no-liftoff`, so the wasm module is
compiled straight to optimized code instead of running the first case in V8's baseline compiler and tiering up.

## Measured

On the practice set (4 cases, ~8.5 MB of input, ~1.98 MB of answers), CPU time (user + system) of `node main.ts`, the
median of 11 interleaved runs on one 4-core AMD EPYC 9D25 container:

| entry | CPU time | vs baseline | net of the null control |
| --- | --- | --- | --- |
| do-nothing node entry (the null control) | 0.162 s | — | — |
| `baselines/makefun-diff` (house baseline, in the kit) | 1.805 s | 1.00x | 1.643 s |
| this entry | 0.412-0.425 s | **4.3x** | 0.253-0.263 s, **6.4x** |

Inside a run (warm, every phase a CPU/wall mark): JSON decode 19 ms, the module's own work 129 ms (split and intern
~37 ms, search ~87 ms, patch ~5 ms), the patch's JSON escaping 6 ms, the output pieces 4 ms. The kit's `grade-local`
(process driver) passes all 4 cases and reproduces byte for byte across its two executions.

## Repository

    solve.js        the entry: run(input) and answersOf(cases.json bytes), with the wasm module inlined as base64
    main.ts         the program the harness runs: cases.json's bytes in, answers.json out
    src/solve.ts    the AssemblyScript source of the module: split, intern, search, patch
    src/diff.ts     the search core (AssemblyScript), imported by src/solve.ts
    src/json.ts     the JSON in and out of the module: decodeJson, escapeJson
    build.mjs       compiles src/solve.ts and inlines the module into solve.js
    LICENSE         MIT
    diffspeed-report.md   build report: design, what was tried, verification, timings

`build.mjs` runs `asc src/solve.ts --outFile build/diff.wasm --optimize --noAssert --runtime stub --enable simd --use
abort=` (AssemblyScript 0.28, `npm i assemblyscript@0.28`) and base64s the module into the `WASM_B64` constant. Nothing
is installed or fetched when the entry runs.

MIT, see `LICENSE`.
