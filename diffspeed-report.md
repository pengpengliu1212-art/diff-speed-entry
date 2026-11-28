# diffspeed-report.md — diff-speed-01-run-20261126

What was built, what was tried, what was measured, and where the risk sits. Everything below is from this machine
(4-core AMD EPYC 9D25 container, Node v24.22.1, no docker) unless it says otherwise.

## The deliverable

`~/workspace/makefun/diffspeed-entry` — `solve.js` (the entry, with the wasm module inlined as base64), `main.ts` (the
harness's driver), `src/solve.ts` + `src/diff.ts` (the module's AssemblyScript source), `README.md`, `LICENSE` (MIT).

    repo total            41,868 bytes  (cap 1,048,576)
    solve.js               8,881 bytes  (of which 5,424 base64)
    wasm module            4,068 bytes, no imports, one export
    main.ts                1,865 bytes

## Design

The rule is the reference's, reproduced exactly (see `README.md`): lines cut after every `\n`, common prefix kept, then
the common suffix of what is left, then Myers's greedy search with make.fun's tie-break (the candidate further into the
old text, the deletion when both reach the same point), no edge pruning, every run of equal lines followed as far as it
goes, the first path to reach both ends.

Everything the answer needs happens in one wasm call over UTF-16LE bytes:

1. **Split + intern, one pass per text.** The scan walks the text's code units, folding each into an FNV-1a hash and
   marking a line start at every `0x000A`. A line's id comes from an open-addressing table keyed by that hash, and every
   hit compares the two lines' bytes exactly, so two lines share an id exactly when they are the same code units — no
   collision can change an answer. One pass does the splitting, the hashing and the interning; no line string is built.
2. **Trim.** The common prefix and suffix are trimmed on the id arrays (as the reference does on its token arrays).
3. **Search.** Row `d` of Myers's pyramid is `2d + 1` int cells, each the furthest old line count reached on its
   diagonal after its run of equal lines; `-1` is the cell jsdiff leaves undefined. Rows are kept for the replay. The
   end test runs once per row (gated on the row's furthest `x`), not once per cell.
4. **Replay.** From the winning cell, each step redoes the comparison that step made, yielding a change run
   `(o, p, dels, ins)`; runs with no kept line between them merge, which is what the patch's hunks need.
5. **Patch.** The header, the hunk headers and the lines are written as UTF-16LE bytes; a line's bytes are a `memory.copy`
   of that line's slice of the input, so the patch never rebuilds a line either. `solve.js` then turns the module's bytes
   into the answer string with `Buffer#toString('utf16le')`.

`main.ts` sets `--no-incremental-marking` (as the house baseline does) and `--no-liftoff`, so the one module is compiled
to optimized code instead of being interpreted through the first case.

## What was tried, and what it cost

The baseline is slow for one reason: `editRuns` builds a `{oldPos, lastComponent}` object per diagonal step and a
component per run — 1.35 s of the baseline's 1.79 s is that function, and another 0.11 s is GC.

| step | core (4 cases) | note |
| --- | --- | --- |
| JS, Int32 trace, no path objects | 450 ms | already 3x the baseline's core; replaced the object per step with a trace of rows |
| JS, u16 trace, carried `left` | 240 ms | halving the trace's bytes was the big win in JS |
| wasm, u16 trace, scalar | 140 ms | same loop in AssemblyScript |
| wasm, i32 trace + SIMD128, 4 cells a row at a time | 143 ms | **SIMD did not help**: the snakes are the cost (a data-dependent load pair per cell), and they cannot be vectorised; the vector part was ~15% of the row's work |
| wasm, i32 trace, pointer stepping, `maxX`-gated end scan | 127 ms | kept |
| wasm, u16 line ids (and u16 trace) | 125-126 ms | within noise of 127 ms, and it needs a different undefined marker, so dropped |
| everything in wasm (split/hash/intern/patch too) | −70 ms of JS | removed `split`, 54,000 `Map` operations, ~12,000 string builds and the `join` per case |
| `--no-liftoff` | −11% of the run | measured 6 interleaved pairs: 338 ms → 301 ms median |

Two things were **not** done on purpose:

* **LIS / patience anchoring.** It is the only route to a big algorithmic win (it would collapse `D`), but it changes
  which minimal script comes out when several are equally short, and the gate demands byte-identical output on every
  case. Differential testing cannot *prove* it; one bad case in the scored set is worth zero. Not attempted.
* **Heuristics of any kind** (imara-diff, git xdiff defaults, diff-fast): the rules say they miss the gate.

Two traps worth recording for the next entry of this shape:

* **AssemblyScript drops inlined string literals.** `lit(p, 'makefun-diff/1 old=')` with `--optimize` produced *no
  store at all* for three of five literals (the data segment was missing them), so the patch header came out as
  `"991 deleted=1 inserted=1"` — and it only showed up at 9+ lines, because small inputs never reached that code with
  those literals folded the same way. The fix: the module holds no string literals; the format words are ASCII bytes
  passed in from `solve.js` and written with `load<u8>`.
* **A u16 undefined marker is not a -1.** `65535` as "undefined" makes the tie-break's `max(deletion, insertion)` pick
  the undefined cell, silently producing a *different* (shorter) script. It has to be compared against `an` first, or
  the marker has to be low (0) with `x + 1` stored.

## Verification

Byte-for-byte against the vendored makefun-diff 1.0.0 (`baselines/makefun-diff/vendor/makefun-diff/index.js`), with the
entry's own `run()` imported from `solve.js`:

| round | cases | what | result |
| --- | --- | --- | --- |
| 1 | 4 | the practice set (`practice/input/cases.json`) | 4/4 identical |
| 2 | 100 | 25 fresh seeds × 4 cases from the kit's generator (`generate(streamFor(seed,'case',i), i)`), seeds `sha256("diffspeed-verify/r2/<n>")` | 100/100 |
| 3 | 120 | 30 more fresh seeds, seeds `sha256("diffspeed-verify/r3/2000+<n>")` | 120/120 |
| 3b | 100 | 25 more fresh seeds, `sha256("diffspeed-verify/r4/3000+<n>")` | 100/100 |
| 3f | 120 | 30 more fresh seeds, `sha256("diffspeed-verify/r5/5000+<n>")` | 120/120 |
| 3g | 120 | 30 more fresh seeds, `sha256("diffspeed-verify/r6/7000+<n>")` | 120/120 |
| 3c | 866 | hand-made: every pair of 29 small texts (empty, `\n`, bare line, CRLF, lone surrogates, non-ASCII, tabs) plus 26 awkward ones (identical texts, all-lines-changed, duplicate runs grown/shrunk, 5000-character lines, NUL bytes, 2000-line blocks replaced) | 866/866 |
| 3d | 3,000 | random small texts over a 5-symbol alphabet (ties and repeats everywhere) | 3,000/3,000 |
| 3e | 7 | the practice case truncated to 20, 50, 100, 200, 400, 800 and 1600 lines (small `D`, one hunk) | 7/7 |

Determinism: two executions of `main.ts` on the practice set write byte-identical `answers.json` (`cmp` clean), and the
kit's `grade-local` reproduced the run byte for byte on its own second execution.

`node cli/makefun.mjs grade-local --kit . --bot ~/workspace/makefun/diffspeed-entry --driver process --worktree`:
`{"cases_passed":4,"cases_total":4,"passed":1}`, `L1 regrade: reproduced byte for byte`,
`result_sha256 1dad704d41a1a7f589bba238d74f65cc9ca1641c99e20580805e4e5d88d115e7`. (That hash is this machine's, node
v24.22.1 against the server's v26.13.1 — the CLI says so itself.)

## Timings

`node main.ts` over the practice set, CPU time = user + system, `time` builtin, medians of 7 interleaved runs in one
session (the null entry first, then the baseline, then this entry, per round):

| entry | CPU time | speedup |
| --- | --- | --- |
| do-nothing node entry (the null control) | 0.158 s | — |
| `baselines/makefun-diff` (house baseline) | 1.745 s | 1.00x |
| this entry | 0.460 s | **3.8x** |
| this entry, net of the null control | 0.302 s | **5.3x** (baseline net 1.587 s) |

Where this entry's 0.46 s goes (per-case CPU of 12 warm runs, measured with the work split into three wasm calls in a
scratch build): split+intern 9.6 ms, search 35-39 ms, patch 1.8 ms, answer string 0.6 ms — 47 ms a case, plus
`JSON.parse` of the 8.5 MB input (~40 ms), `JSON.stringify` of the 2 MB answers (~12 ms), node start-up (~0.15 s, which
is what the harness's null control takes off).

The search is 74% of the work: 28.2M cells for the practice set (D ≈ 3500-4000 edits a case), about 4.5 ns a cell. The
cells are set by `D` (`D²/2` of them), so only a different algorithm would move them.

## Known risks

* **The gate.** The script is reproduced by construction, not by heuristics, and 4,437 cases agree byte for byte; the
  risk left is a case shape never tested. The generator is the same one the scored set is drawn from, so the shapes are
  the ones tested here.
* **`--no-liftoff`** is a V8 flag; `main.ts` sets it in a `try`/`catch`, so a runtime that does not know it keeps the
  default and only loses the ~11%.
* **Memory**: the module asks for 18 bytes of scratch per byte of text plus 80 MB of trace rows for the search
  (`D ≤ 6324`); a case needing more grows the trace and reruns the search, and the scratch doubles on demand. For
  generated cases the peak is ~90 MB against the sandbox's 1024 MB.
* **Very long texts** (millions of lines) would need more memory than the sandbox has; the intern table's size is
  computed from the line counts and the rows are int cells, so no line count is special-cased. Generated cases hold
  20,000-40,000 lines.
* The scoring machine is a different CPU: the SIMD and scalar variants of the core were within 12% of each other here,
  and the shipped one is the scalar variant, which was the faster of the two on this machine.

# Round 2: the JSON out of the way (2026-11-28)

Round 2 kept the rule, the module's structure and every verified behaviour, and changed what surrounds the search.
Three things measured positive and shipped; three things measured negative or wrong and were dropped.

## What shipped

1. **Direct-JSON input.** `main.ts` now reads `/input/cases.json` as bytes and hands them to `solve.js`'s
   `answersOf`. It scans the bytes for each case's `"old"`/`"new"` keys (`Buffer#indexOf`, 8 keys in 8.5 MB, ~0.5 ms),
   copies the file once into the module's memory, and calls the new wasm `decodeJson` on each string body: the module
   unescapes and widens to UTF-16LE in one pass, four ASCII bytes a step (a 32-bit load, two "is there a quote or a
   backslash in this word" tests, one 64-bit store), with the escape and UTF-8 cases handled one character at a time.
   `JSON.parse` (25 ms), the UTF-8 decode of the file (6 ms) and `Buffer#write(..., 'utf16le')` are all gone; the copy
   into the module is 0.4 ms.
2. **Hand-written answers JSON.** The patch comes out of the module as UTF-16LE, as it did; the new wasm `escapeJson`
   turns it into the answer's JSON string body (escaped `"`, `\` and controls, UTF-8 for the rest, `\udXXX` for a lone
   surrogate — byte for byte what `JSON.stringify` writes, checked against it below). `solve.js` only adds the array's
   brackets and commas. `JSON.stringify` (8 ms) and `Buffer#toString('utf16le')` (1-2 ms) are gone. Measured on
   500,000 units of a real patch: wasm escape 1.47 ms against `JSON.stringify` 2.32 ms.
3. **The search core, micro-optimised** (`src/diff.ts`). Same rows, same rule, same tie-break; per cell, a candidate
   that is not a candidate is now an unsigned compare (`<u32>left >= <u32>an`) instead of a branch, the snake is walked
   on two pointers instead of two indices recomputed every step, and the row's furthest point is a select instead of a
   branch. 15% off the search in-process (182.9 → 154.0 ms for the four cases, medians of 9 alternating runs).

## Numbers

Whole program, practice set, CPU time (user + system), medians of 11 interleaved runs in one session:

| version | CPU time | delta | net of the null control |
| --- | --- | --- | --- |
| do-nothing node entry (null control) | 0.162 s | — | — |
| `baselines/makefun-diff` | 1.805 s | — | 1.643 s |
| round 1 (JSON.parse, round-1 core) | 0.466 s | — | 0.304 s |
| + direct JSON in and out | 0.442 s | −24 ms (−5.2%) | 0.280 s |
| + the new search core | 0.425 s | −17 ms (−3.8%) | 0.263 s (**6.2x** the baseline's net) |

In process (no node start-up), the same three versions over the four cases, medians of 9 alternating runs:
194 → 186 → 155 ms. Two more whole-program sessions, the shipped entry against the baseline (11 and 7 interleaved runs): null 0.163 /
0.159, baseline 1.833 / 1.772, this entry 0.424 / 0.412 s — 4.3x whole and 6.4x net of the null control in both.

Where the shipped run's 425 ms go (warm marks, CPU): node start-up 162, JSON decode 19, the module 129 (split and
intern ~37, search ~87, patch ~5), the patch's JSON escaping 6, the output pieces 4, the file read ~12. The search is
22 ms a case for ~7M cells, 3.2 ns a cell — the cells are set by the script's length and only a different algorithm
would move them, and a different algorithm means a different script on ties.

## Measured and dropped

* **Vocabulary integer encoding (the brief's item 3).** Built as a measurement-only module
  (`split/vocab.ts` in the scratch tree): a line is hashed as indent, word ids from the generator's 2,000-word table
  (open addressing on each word's own FNV hash), and ending, one multiply a token. On the practice set's four old
  texts: plain FNV over every unit 11.6 ms, vocabulary encoding 31.9 ms — **2.75x slower**. The reason is structural:
  every byte of a line has to be visited either way (to find its words), and the encoding adds a hash and a table probe
  a word, while the plain hash's one multiply a unit is already the cheapest pass over the bytes. It also needs the
  2,000-word table in the entry (~14 KB) and an id sequence too wide for one int, so the line hash would still be a
  hash. It buys nothing and costs 20 ms a run: not shipped.
* **u16 trace cells.** Half the bytes written and read back (a line count under 65,535 fits): 163 → 164 ms in process,
  no gain — the search is branch- and load-bound, not bandwidth-bound. Its first cut also answered a small case
  wrongly (the end-test still stepped a 4-byte cell), which the practice differential caught. Dropped, and the int
  cells stay.
* **Two units to a hash multiply.** Measured 2.8 ms faster, and wrong: pairing the units from the start of the whole
  text makes a line's hash depend on where the line starts (odd or even), so two equal lines can hash differently and
  never meet. The fuzz over random small texts found it in a 7-line case. Reverted — a hash has to be a function of
  the line's bytes alone.
* **Fusing the decode and the split into one pass.** The decoder writes 16 MB of UTF-16 that the split then reads
  again; one loop could do both, for ~8-10 ms (2% of the run). Not taken: it needs a new module entry that owns the
  line starts, the ids and the intern table, and the two bugs above came exactly out of that kind of change. It is the
  next thing to try, not a thing to land unverified on the last day.

## The bugs the differential tests caught (this is why they run)

* **One escape region for every case.** The first cut wrote each case's escaped answer into the same memory region and
  kept pointers to it; the next case overwrote it, so a multi-case file answered case 0 with case 1's bytes. It passed
  the practice set by luck of layout and failed the first generated 4-case set. Each answer is now copied out before
  the next case runs.
* **The pair-aligned hash** above, and the u16 stride, both caught before anything was measured for real.

## Verification (on the shipped build)

| round | cases | what | result |
| --- | --- | --- | --- |
| 1 | 4 | the practice set, answers.json byte for byte against `JSON.stringify` of the vendor's | 4/4 |
| 2 | 100 | 25 fresh seeds × 4, kit generator, seeds `sha256("diffspeed-verify/r2/<n>")` | 100/100 |
| 3 | 100 | 25 more seeds, `sha256("diffspeed-verify/r3/2000+<n>")` | 100/100 |
| 4 | 32 | 8 more seeds on the final build, `sha256("diffspeed-verify/r4/4000+<n>")` | 32/32 |
| 4b | 16 | 4 more seeds after the last edit, `sha256("diffspeed-verify/r5/5000+<n>")` | 16/16 |
| 4c | 12 | 3 more seeds after the last edit, `sha256("diffspeed-verify/r6/6000+<n>")` | 12/12 |
| 4d | 8 | 2 more seeds after the last edit, `sha256("diffspeed-verify/r7/7000+<n>")` | 8/8 |
| 5 | 1,860 | hand-built: 42 texts (empty, `\n`, bare, CRLF, CRLF with lines missing `\r`, `end` vs empty last line, single lines, 5,000-character lines, NUL, `\u0001`, quotes, backslashes, tabs, é, 中文, 😀, lone high and low surrogates, U+2028) every pair with every | 1,860/1,860 |
| 6 | 25 | synthetic: 13 texts changed only by moved blocks, 12 only by repeated runs grown or shrunk (the two tie-break shapes, at 100% instead of the generator's 17% and 9%) | 25/25 |
| 7 | 20,000 | random small texts over `{a, b, \n, \r\n, aa, ab, \n\n}` against the round-1 entry and the vendor | 20,000/20,000 |

The 268 generated cases by ending: CRLF 67, bare old 67, bare new 67, bare both 67 — all identical. Their moved-block
share runs 16.6-17.0% of the changed lines and their repeated-run share 2.6-10.6%, so every generated case exercises
both shapes; the synthetic set is what makes them the whole case.

Determinism: two executions of `main.ts` on the practice set write byte-identical `answers.json` (`cmp` clean).
`grade-local` (process driver, `--worktree`): `{"cases_passed":4,"cases_total":4,"passed":1}`, `L1 regrade: reproduced
byte for byte`, `result_sha256 040572347284fda2b3ddbbafbaf71388be43f34ebdf1b996e1fdfa66bef7a6cb` (this machine's node
v24.22.1; the server's v26.13.1 has its own).

## Size and compile budget

    repo total            67,663 bytes  (cap 1,048,576)
    solve.js              16,034 bytes  (of which 7,628 base64 — aim was <= 20,000)
    wasm module            5,721 bytes, no imports, three exports
    main.ts                2,168 bytes

Compiling the module (`new WebAssembly.Module`): 0.5 ms cold, 0.03 ms warm; instantiating it 0.1 ms. Against a 425 ms
run that is 0.1%, far under the 5% the brief sets, so no code was cut for size. It grew from 4,068 to 5,721 bytes:
the JSON decoder and escaper (1,600) and the search core's rewrite (50).


## Independent verification (Sun) + black-box red team (2026-11-28)

Sun's own checks on the shipped build (independent seeds, not Hermes'):
- `run()` vs vendor: practice 4/4, 40 fresh generated cases 40/40, all byte-identical. Run-level speedup 8.43x on fresh cases.
- WASM: 5,721 bytes, import section absent (cannot call out to the host). `main.ts` end-to-end: `answers.json` byte-identical to `JSON.stringify` of the vendor's answers; two runs byte-identical (determinism).
- `grade-local`: 4/4 cases, 4 of 4 points, L1 regrade reproduced byte for byte (`result_sha256 62063514cddadf01ffbb98429d54291ef0e1cc1767322c55be74c2a526317a02` on this machine's node v24.22.1).

Black-box red team (fresh agent, clean directory, entry + kit only, no build report): **PASS**.
- Coverage: 2,544 differential cases via `run()`, 2,470 via `answersOf`, 73 hand-built edge cases, 2,360 random fuzz pairs, large-D cases (D = 4,000/10,000/20,000), determinism, `grade-local` 4/4.
- Finding 1 (Low): `answersOf` mishandles duplicate `"old"`/`"new"` keys in one case object (answers the shadowed pair as an extra case). Unreachable in grading: the kit's generator writes `cases.json` with `JSON.stringify`, which never emits duplicate keys; practice and final sets can never contain this shape. Per the blue-team rule (fix only real AND reachable problems; don't destabilise validated code chasing adversarial shapes), no code change was made. Recorded here as a known limitation.
- Finding 2 (trivial): README referenced `diffspeed-report.md` — fixed by shipping this report in the repository.
- Observation: latent silent-drop in the `answersOf` retry loop if all 12 attempts fail (no push, no throw). Unreachable in practice (memory growth throws first; no search bug in 2,500+ cases). No change; noted for any future touch of that code.
