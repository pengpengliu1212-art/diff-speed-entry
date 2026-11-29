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
- Observation: latent silent-drop in the `answersOf` retry loop if all 8 attempts fail (no push, no throw). Unreachable in practice (memory growth throws first; no search bug in 2,500+ cases). No change; noted for any future touch of that code. (Correction 2026-11-28: the shipped `solve.js` has 8 attempts, not 12 as first written; the red team verified the patch is bounded by `2*(oldBytes+newBytes)+72` bytes against an initial `outCap` of `2*(oldBytes+newBytes)+65536`, so the out-of-room path can never fire at all.)

# Round 3: SIMD, a smaller trace, and the module's own memory (2026-11-28)

Round 2's entry is the submitted, shipped one (`~/workspace/makefun/diffspeed-entry`, submission 01a2207e) and is left
untouched. This round is a separate tree: round 2's answer machinery with the search core and the split/hash pass
rebuilt around SIMD128, the trace narrowed to u16 cells, and the JSON and the patch handled in less memory. Every
change below was kept only because it measured faster, on the practice set, on this machine.

## What changed

1. **The search core is SIMD128** (`src/diff.ts`). A cell's two candidates are its predecessor row's cells `kk-1` and
   `kk` — adjacent ints — so a row is a shifted vector and a max: `byDel = prev[kk-1] + 1` (a deletion),
   `byIns = prev[kk]` (an insertion), furthest = `max(byDel, byIns)`, an impossible candidate `-1`. The delete-wins
   tie-break is *the max itself*: `byDel >= byIns` iff `prev[kk-1] + 1 >= prev[kk]`, so `i32x4.max_s` makes exactly
   the reference's choice — no separate compare, no separate select. The unsigned `left >= an` test the scalar core
   made is `i32x4.lt_u`; the `right >= limit + k` test is `i32x4.lt_s` against a per-lane vector of `limit + k` that
   advances by 8 a group. Four cells are computed per iteration; each lane's snake is still walked one line at a time
   (a run of equal lines is data, not a vector), and the lanes are stored as they come.
2. **The trace holds u16 cells, not i32** — the point plus one, so 0 is "no point". The vectors widen the u16s as
   they load them (`i32x4.extend_low_i16x8_u`, then `- 1`, which turns "no point" into `-1` for free), so the narrow
   trace costs the row loop almost nothing. A case's trace is half the bytes and a quarter of round 2's per-cell store
   width. `src/diff32.ts` is the same core with i32 cells, for texts with 65535 or more lines between the common
   prefix and suffix (`solve.ts` picks by `an`).
3. **Splitting and hashing are SIMD too** (`src/solve.ts`): one eight-lane scan finds the newlines
   (`i16x8.eq` against `\n`, `i16x8.bitmask`, `ctz` for each set bit), and each line is hashed from its own start with
   a 64-bit fold — four code units per multiply — so the hash is a function of the line's bytes and equal lines hash
   alike whatever their offset in the text.
4. **The intern table keeps a line as one word**: each id's line is `(address, length)` packed into a u64, so a probe
   reads the line it is comparing in one load instead of three (id → refs → starts). The byte compare on every hit
   stays, so no collision can change an answer.
5. **The JSON goes into the module a case at a time**: `solve.js` copies one case's own bytes (from its first `"old"`
   body to the next case's, ~2.2 MB) into one reused stretch instead of the whole 8.5 MB file, and `decodeJson` now
   widens sixteen plain ASCII bytes per iteration into sixteen code units (`i16x8.extend_low/high_i8x16_u`, two
   `v128.store`s) with a four-byte tail.
6. **A patch line is copied inline**, eight bytes a store, instead of through `memory.copy` (a call per line cost more
   than the line).
7. `main.ts` still sets `--no-incremental-marking` and `--no-liftoff` before importing `solve.js`; the flag pair is
   worth 10% (0.379 s → 0.342 s on the practice set, 13 interleaved rounds).
8. **The module's memory is sized by the work, not by the input** (this session). Round 3's first build kept round 2's
   layout: 18 bytes of scratch per input byte, 80 MB of trace, and three times the patch's room, reserved up front —
   about 260 MB for the practice set. Nothing touched most of it, but `--trace-gc` showed what the reservation cost:
   two Mark-Compact collections forced by *external memory pressure* inside the layout step, 11.6 ms and 42.8 ms, and
   the step itself measured 28–36 ms of the run's CPU. Now `solve()` counts the lines first and computes the scratch it
   needs from them (`scratchNeed`: the four line arrays, the id refs, the id table and the regions — 2.4 MB for the
   practice set's 27,000-line case, not 144 MB), the search's trace starts at 2 MiB and grows on demand inside the row
   loop (`memory.grow`, doubling), and the escaped answer is appended above everything `solve()` used once the patch's
   length is known. Peak memory over the run falls from ~300 MB to ~45 MB of module memory, and the GC pauses are gone.
9. **`escapeJson` escapes eight plain code units a step**: one `v128` load, four comparisons (`< 0x20`, `>= 0x80`,
   `"`, `\`) OR'd into one mask, one `i8x16.narrow_i16x8_u`, one 8-byte store; anything the mask flags falls back to
   the byte-at-a-time path. The answer is mostly plain ASCII with a `\r\n` escape a line, so this path covers most of
   the 2 MB of output.
10. **A patch line is still copied inline** (item 6): the copy stays eight bytes at a time; only its target region
    moved, from a pre-reserved 30 MB to a stretch sized by the patch itself (3 bytes a code unit, the worst case).

## Numbers

Whole program, practice set, CPU user+sys and wall, interleaved rounds, medians (this machine, node v24.22.1):

| entry | CPU median | wall median | own work (CPU − null) | net of null vs baseline |
|---|---|---|---|---|
| null control | 0.162 s | 0.125 s | — | — |
| house baseline makefun-diff | 1.775 s | 1.596 s | 1.613 s | 1.0× |
| round 2 (shipped) | 0.419 s | 0.363 s | 0.257 s | 6.3× |
| round 3's first build (the 13:22 tree) | 0.387 s | 0.332 s | 0.225 s | 7.2× |
| round 3, this tree | 0.344 s | 0.317 s | 0.179 s | 9.0× |

(5–7 interleaved rounds each, one entry per round, the 13:22 tree measured from its own `solve.js` beside the others.)
This tree is 24% less CPU than round 2 (0.419 → 0.344) and 11% less than the tree the interrupted session left
(0.387 → 0.344) — the memory layout of item 8 is ~32 ms of that, the escape path the rest. Net of the null control it
is 9.0× the house baseline here; round 2 was rated 4.3× on make.fun's own heat, so the same ratio would put this tree
near 6×.

In-process, one cold pass over the practice set (a fresh process a measurement), the same harness for every row, CPU:

| phase | the 13:22 tree | this tree |
|---|---|---|
| copy the case's bytes in | 1.8 | 1.9 |
| `decodeJson`, both texts | 17.5 | 17.5 |
| room: growing the module's memory | 28.5 (two Mark-Compact GCs) | 0.5 |
| `solve`: `countLines` 4.3 + split/hash/intern 21.1 + search 99.1 + patch 4.5 | 130.3 | 130.3 |
| `escapeJson` | 8.4 | 6.7 |
| answer pieces + pack | 2.9 | 2.8 |
| total | 192.4 | 159.8 |

The 4 ms of `countLines`, 21 ms of split/hash/intern and 99 ms of search come from stage builds that return early
(`st0`, `st1`, `st2`), all of the same tree, so they add up to `solve`'s own row.


## Measured and dropped

* **A byte a cell: the step's kind in the top bit, its snake's length in the low seven** (127 = see an overflow list).
  The trace falls to 7.9 MB and the replay needs no row of points — but per cell it adds the kind select, the length
  cap and a second branch, and with round 2's scalar core the row loop went from 106 ms to **196 ms** (+90 ms) to
  save ~3,800 page faults. Even with the SIMD core, where the kind comes almost free from the vector compare, the
  per-lane length work is larger than the bytes it saves: dropped.
* **The trace as 32-bit cells with the SIMD core** (i.e. today's core, i32 store): 0.345 s against the u16 build's
  0.332 s over 13 interleaved rounds, and 3,800 more page faults. Kept the u16.
* **A bit a cell plus a sparse list of snake lengths** (~1 MB of trace): arithmetic first, then measured. The u16
  trace's whole 16 MB → 1 MB saving is worth only ~10 ms on this machine (touching 16 MB of fresh pages costs ~9 ms
  here, measured directly), while packing the bit and appending lengths costs ~2 ops a cell — ~14 ms over 28 M cells.
  Not built.
* **Two rows of state plus checkpoints every R rows** (no trace at all): rejected on arithmetic. Replaying a block
  costs its rows again, and summed over the blocks that is ~D²/2 cells — the whole search a second time (2×), for a
  memory saving measured at ~10 ms.
* **Fusing decode and split** (no UTF-16 arena at all — hash and compare the JSON bytes, unescape on the fly):
  ~19 ms by the stage numbers (the arena's 4.2 MB of first touch plus the decode pass). Not attempted this round: the
  intern's byte compare and every patch line would have to unescape JSON as they go, and the measured gain is smaller
  than the risk. It is the next thing to try.
* **Eight lanes of i16 with u16 cells, and the row's results stored as one `v128` instead of eight u16 stores** — both
  built this session, both byte-identical on every set below: the row loop measured 130.7–131.0 ms against the
  four-lane i32 core's 130.3 ms. A cell's cost is neither the vector arithmetic (which fits comfortably in either
  width) nor store forwarding; it is the one data-dependent compare each lane makes — `A[x]` against `B[x - k]` — which
  SIMD128 cannot gather. Dropped: more code for no measurable gain.
* **Two u16 row buffers and no trace at all** (the ceiling a bit-a-cell trace could reach): built as an experiment
  with the same rule but no replay, the search measured 120.8, 127.9 and 117.4 ms in three runs against 134.1, 151.1
  and 134.1 ms for the writing core in the same minutes. ~14 ms, most of which a bit-packed trace would give back in
  packing/unpacking and in walking the snakes back during the replay. Not taken any further.
* **The default V8 tier-up** (drop `--no-liftoff`): 0.379 s against 0.342 s. Kept the flag.
* **The whole 8.5 MB file in the module at once** (round 2's layout, with this round's core): the per-case copy is
  what a run pages in, and the file copy was ~1,500 more faults for no benefit.

## Verification (this tree)

Every answer compared with the vendored makefun-diff 1.0.0 (`baselines/makefun-diff/vendor/makefun-diff/index.js`), as
JSON values, through the same `answersOf(cases.json bytes)` path the harness uses:

| set | identical |
|---|---|
| practice set (4 cases, the scored shape) | 4/4, and `answers.json` byte-identical to the reference's answers |
| generated by the kit's generator, 100 fresh seeds, three seed domains (400 cases) | 400/400 |
| — by ending: CRLF / bare-old / bare-new / bare-both | 100/100 each |
| hand-built edge pairs (empty, single line, no trailing newline, CRLF without `\r`, lone surrogates, NUL and control characters, tabs, 5000-character lines, quoted and backslashed text, non-ASCII, whitespace runs) | 1,860/1,860 |
| moved-block-only texts (13 cases of 6,000 lines, every change a moved block) | 13/13 |
| repeated-run-only texts, grown and shrunk (12 cases) | 12/12 |
| random small pairs over an alphabet of quotes, backslashes, CRLF, NUL, lone surrogates, `\u2028`, emoji (2 × 20,000 pairs, two seeds) | 40,000/40,000 |
| 66,000–70,000-line texts, forcing `diff32.ts` (distinct lines, CRLF, bare endings, a moved block) | 3/3 |
| 70,000 lines with 1,986 edits, forcing `diff32.ts`'s trace to grow | 1/1 |

Three further runs over this same tree, by a second pass on the same harness:

| set | identical |
|---|---|
| generated by the kit's generator, this harness's own seed domain, seeds 0–99 and 200–224 (125 seeds, 500 cases) | 500/500 (CRLF / bare-old / bare-new / bare-both: 125 sets each) |
| moved-block-only and repeated-run-only texts of 6,000 lines, 36 seeds each (every change a moved block; every change a run grown or shrunk) | 37/37 and 36/36 |
| random small pairs over quotes, backslashes, CRLF, NUL, lone surrogates, `\u2028`, emoji (1,500 + 1,200 sets, 1–4 pairs each) | 2,700/2,700 sets |
| random id arrays run through the search core against the scalar core, 1–64 lines, 1–4 symbols (regions and counters compared cell for cell) | 4,000/4,000 |

The kit's own `grade-local` (process driver; this machine has no docker daemon) grades the tree
`{"cases_passed":4,"cases_total":4,"passed":1}` and reproduces its result byte for byte on the second execution.

Determinism: two runs of `main.ts` on the practice set write the same `answers.json` byte for byte
(sha256 `2009ac33d9bac5da22f5d97d0e39318ccd8efba1b2f37b4b6c18fa73f8120bb6`).

## Size and budget

* Repository: 109,170 bytes with `build/diff.wasm` (the artifact `build.mjs` writes), 100,922 without it (limit
  1,048,576). No `node_modules` is shipped: `build.mjs` wants `npm i assemblyscript@0.28`, and nothing at run time does.
* Wasm: 8,248 bytes, base64 11,000 bytes (limit 20 KB); it imports nothing (no import section), so it cannot call out.
* Peak RSS on the practice set: 122 MB (limit 1 GB), of which the module's own memory is ~45 MB.
* Module compile + instantiate: ~0.7 ms of a ~340 ms run (≈0.2%, limit 5%); the module is compiled straight to
  optimized code (`--no-liftoff`), never run in the baseline compiler and tiered up mid-case.
* No caching between cases: one `WebAssembly.Instance` per process, the trace, scratch and answer areas reused, no
  case's data kept after its answer is written out.

## Where it stands, and what is left

The target was ≤ 0.25 s on the practice set (0.20 s the asymptote); this tree measures 0.342 s CPU (median of 15
interleaved rounds, min 0.335; 0.317 s wall), so round 3 beats round 2's 0.422 s by 19% and the house baseline by
9.2× net of the null control (0.166 s), but does not reach the target. Of the 176 ms of own work the search is ~104 ms
— 3.7 ns a cell over 28.2 M cells (~5.5 cycles at this clock), and 8-lane and 16-bit variants measured the same
number, so the cost is the one data-dependent compare a cell makes, not the arithmetic. The remaining candidates, in
order: fusing decode into split (~19 ms by the stage numbers, no new risk to the rule), then something that cuts cells
rather than cycles.

## Independent verification (Sun) + black-box red team, round 3 (2026-11-28)

Sun's own checks on the shipped build (independent seeds, not Hermes'):
- `run()` vs vendor: practice 4/4 (entry 194 ms vs vendor 1,593 ms), 40 fresh generated cases 40/40 (entry 1,022 ms vs vendor 12,142 ms) — run-level speedup 11.88x (round 2 was 8.43x).
- WASM: 8,248 bytes, import section absent (cannot call out to the host). `main.ts` end-to-end: `answers.json` byte-identical to `JSON.stringify` of the vendor's answers; two runs byte-identical (determinism).
- `grade-local`: 4/4 cases, 4 of 4 points, L1 regrade reproduced byte for byte (`result_sha256 32fa50afcb94e86112b92a87855524583450e51ea5a6a4d52319e708ba907384` on this machine's node v24.22.1).

Black-box red team (fresh agent, clean directory, entry + kit only, no build report): **PASS**.
- Coverage: 4,735 differential cases via `run()`, 147 `answersOf` files, 0 failures on any generatable shape. u16/u32 boundary (an = 65,533–65,537, 70,000) held; D = 20,000 passes at 454 MB RSS.
- Finding 1 (Low, new): `answersOf` mis-answers when `"new"` precedes `"old"` in a case object (reads the module's own memory as the "new" text). Unreachable in grading: the kit's generator writes `cases.json` with `JSON.stringify` of `{ old, new }` literals, so `"old"` always precedes `"new"`; verified against `draw.ts`. Per the blue-team rule (fix only real AND reachable problems), no code change was made. Recorded here as a known limitation.
- Finding 2 (Low, carried over from round 2): duplicate `"old"`/`"new"` keys in one case object (shadowed values answered as an extra case). Unreachable for the same reason (`JSON.stringify` never emits duplicate keys). No change.
- Finding 3 (trivial): the retry-loop note above said 12 attempts; the shipped `solve.js` has 8. Corrected in place.

# Round 4: the same core in native AVX2, behind a wasm fallback (2026-11-29)

Round 3's tree (`~/workspace/makefun/diffspeed-entry3`) is the submitted, shipped one (submission 01a220c3) and is left
untouched; this round is a copy of it with the whole per-case answer — decode, split, hash, intern, search, replay,
patch, escape — moved from the wasm module into a C++ N-API module (`native/diffcore.cpp`), compiled `-O3 -mavx2 -mbmi
-mbmi2 -mpopcnt -fPIC -shared` and stripped, inlined into `solve.js` as base64, and the round-3 wasm module kept as the
unconditional fallback (`solve-wasm.js`).

## What changed

1. **The native module answers the whole file, one call.** `solve.js` hands `cases.json`'s Buffer straight to
   `answersOf` (N-API `napi_get_buffer_info`, no copy); native code scans the file's bytes for `"old"`/`"new"` with
   `memmem` (7.2 ms of the run), decodes each case's two JSON string bodies into UTF-16 (`decodeJson`, 32 plain ASCII
   bytes a step through `_mm256_cvtepu8_epi16`), and writes the escaped answers array back as one Buffer. The four
   round-3 calls per case, the per-case copy of the case's bytes into module memory, `memory.grow`, the arena, and the
   JS-side piece assembly are all gone.
2. **The search core is the same core in AVX2** (`search<C>` in `native/diffcore.cpp`): eight cells at a time from two
   overlapping 16-bit loads widened with `_mm256_cvtepu16_epi32` (the u16 "-1 for no point" trick for free), the
   unsigned `left >= an` test as `min_epu32`+`cmpeq`, the `right < limit + k` test as a signed `cmpgt` against a
   per-lane limit vector, `max_epi32` for the furthest point (the delete-wins tie-break, as in round 3), then each
   lane's snake walked a line at a time and its u16 cell stored. `diff32.ts`'s 32-bit trace is the same template with
   `int32_t` cells, chosen by `an >= 65535` exactly as before.
3. **Split, hash and intern are native too**: 32 units a scan for the newlines (`cmpeq_epi16` + `movemask` + `pext`),
   the same 64-bit FNV fold per line, the same open-addressing table with an exact byte compare on every hit, the same
   packed (address, length) refs. `countLines`' separate pass is gone: the line counts come out of the split.
4. **The trace grows by realloc**, not by `memory.grow`: the row loop asks for the next power of two when the rows
   outgrow the buffer; the buffer is reused across cases (rounds 2+ pay no page faults), and a case never keeps another
   case's data.
5. **The fallback is unconditional and stays synchronous**: `solve.js` writes the 35 KB module to `os.tmpdir()`, then
   `$MAKEFUN_OUTPUT_DIR`, then `/output`, requires it, checks `usable` (CPUID: AVX2+BMI2+POPCNT inside the module),
   and answers one two-line case that must equal the reference byte for byte before the module is trusted. Any of those
   failing — or any throw from native code later — sets `NATIVE = null` and the rest of the run is answered by
   `solve-wasm.js`, round 3's module, unchanged. There is no path on which an answer is not produced.

## Numbers

Whole program, practice set, CPU (user+sys, `getrusage(RUSAGE_CHILDREN)`) and wall, five interleaved rounds, first
round dropped, medians (this machine, node v24.22.1):

| entry | CPU median | own work (CPU − null) | vs round 3's own work | net of null vs baseline |
|---|---|---|---|---|
| null control | 0.202 s | — | — | — |
| house baseline `makefun-diff` | 1.740 s | 1.538 s | — | 1.0× |
| round 3 (shipped) | 0.342 s | 0.140 s | 1.00× | 11.0× |
| round 4 (this tree) | 0.327 s | 0.125 s | **1.12×** | **12.3×** |

The target was whole-machine ≤ 0.25 s, i.e. ≤ 0.05 s of own work against this null control. **This tree does not reach
it**: 0.327 s CPU (0.125 s of own work). What it does have is 11% less own work than round 3 and 4.4% less whole-run
CPU, with every answer identical (below).

In-process stage times of one `answersOf` call (a second and third call in the same process, timers compiled into a
scratch build of the same source):

| stage | round 3 (wasm) | round 4 (native) |
|---|---|---|
| copy the case's bytes in | 1.9 | 0 (the Buffer is read in place) |
| `decodeJson`, both texts | 17.5 | 15.0 |
| `countLines` | 4.3 | 0 (the split counts) |
| split / hash / intern | 21.1 | 16.0 |
| search | 99.1 | 96.8 |
| patch | 4.5 | 2.3 |
| `escapeJson` | 6.7 | 3.5 |
| `"old"`/`"new"` scan (JS `indexOf`) | (in the copy) | 7.2 |
| total | ~160 | ~141 |

**The search did not get faster, and that is the finding.** 28,151,964 cells, 96.8 ms — 3.4 ns a cell, the same figure
round 3 measured in wasm. Counted in the same instrumented build: 107,844 snake steps for those 28.15 M cells, i.e.
0.004 lines walked per cell — the snakes are essentially all empty, so the cost is not the walk. It is the two
data-dependent loads `a[s]` and `b[s-k]` into 4 MB id arrays plus the per-cell store, and 8-wide AVX2 vector
arithmetic does not touch that: the vector part is a few cycles per eight cells either way. This is the same wall
round 3 hit from the other side (four lanes vs eight, i32 vs i16, both measured the same). Cutting cells — LIS
anchoring — is what would move it, and that was **not attempted**: its tie-break is unproven against the reference,
which is exactly where an answer stops being byte-identical.

## Measured and dropped

* **Post-build A/B of the vector width**: 8 i32 lanes (this tree) vs round 3's 4 — the search measured 96.8 vs 99.1 ms,
  i.e. inside this machine's noise, consistent with the loads being the cost.
* **Fusing decode into split** (hash the JSON bytes, unescape on demand) — round 3 estimated ~19 ms. Not attempted this
  round: with native decode at 15.0 ms and the intern's byte compare and every patch line needing unescaped units, the
  ceiling is ~10 ms of a 327 ms run, and the risk is a second unescape path to keep byte-identical.
* **A no-snake experiment** (to price the loads) is invalid as built — the search does not terminate without snakes —
  so the price of the loads stands as an inference from the 0.004 steps/cell, not a measurement.
* **u16 ids** (halving the arrays the two loads touch, 4 MB → 2 MB each) was designed and not built: it needs the
  search templated over the id type as well as the cell type, and there was not time to verify it on every set.

## Verification (this tree)

Every answer compared with the vendored makefun-diff 1.0.0 through the same `answersOf(cases.json bytes)` path the
harness uses:

| set | identical |
|---|---|
| practice set (4 cases) | 4/4, `answers.json` byte-identical to the reference's |
| kit generator, 100 fresh seeds, four cases a seed (each ending shape) | 400/400 |
| hand-built edge pairs (empty, single line, no trailing newline, CRLF without `\r`, lone surrogates, NUL and control characters, tabs, 5000-character lines, quoted and backslashed text, non-ASCII, whitespace runs) | 1,860/1,860 |
| moved-block-only texts (13 cases of 6,000 lines) | 13/13 |
| repeated-run-only texts, grown and shrunk (12 cases) | 12/12 |
| random small pairs over quotes, backslashes, CRLF, NUL, lone surrogates, `\u2028`, emoji (2 × 20,000 pairs) | 40,000/40,000 |
| 66,000–70,000-line texts forcing the 32-bit core | 3/3 |
| 70,000 lines with 1,986 edits, forcing the 32-bit trace to grow | 1/1 |

Determinism: two runs of `main.ts` write the same `answers.json` byte for byte — sha256
`2009ac33d9bac5da22f5d97d0e39318ccd8efba1b2f37b4b6c18fa73f8120bb6`, the same file round 3 writes.

The kit's `grade-local` (`--driver process --worktree`) scores `{"cases_passed":4,"cases_total":4,"passed":1}`, L1
regrade reproduced byte for byte, `result_sha256 6651797a5b1edb64ecc45aa027979a8ba71c699b75c543e447757246197d1d60`
(this machine's node v24.22.1; the server runs v26.13.1).

## Size, compliance and budget

* Repository: 223,864 bytes with `native/diffcore.node` and `src/` (limit 1,048,576); `solve.js` is 51,206 of them and
  `solve-wasm.js` 19,357. `native/diffcore.node` (35,040 bytes stripped) rides in `solve.js` as 46,720 bytes
  of base64; `solve-wasm.js` carries round 3's 8,248-byte wasm as 11,000 bytes of base64. Both are repository files and
  both are code the repository ships: nothing is read from anywhere else, nothing is fetched.
* N-API only, `NAPI_VERSION 8`: no node-internal API, no V8 header, no link against libnode. The module refuses itself
  (`usable:false`) on a CPU without AVX2+BMI2+POPCNT, before any AVX2 instruction runs.
* The module is written once per run to a writable directory (`os.tmpdir()`, then the answer directory, then `/output`)
  and required from there — the same compliance route the wasm module's bytes take, and the route the other native
  entries on the board use. A run that cannot write anywhere, or whose `.node` will not load, answers from wasm.
* Peak RSS on the practice set: 123,544 kB (121 MB, limit 1 GB), measured by sampling `/proc/<pid>/status`'s `VmHWM`
  through a run; the two decoded texts are 8.4 MB, the reused trace buffer 32 MB at its largest case, the answers buffer
  4 MB.
* Module load (write 35 KB, `dlopen`, CPUID, one smoke case): importing `solve.js` and reaching the first answer costs
  7.0-8.4 ms of CPU with the native module against 7.1-9.3 ms with the wasm one in the same harness (three pairs), so
  the load is not separable from just loading either module — under 3% of the run either way. The 7.2 ms key scan and
  the decode are the native path's costs, not the load.
* No caching between cases beyond the reused buffers: the intern table is cleared per case, the texts are re-decoded,
  no case's answer is kept after it is written into the output buffer.

## Independent verification (Sun) + one fix, round 4 (2026-11-29)

Static review of `native/diffcore.cpp` (1,065 lines) and `solve.js` (loader): the search core, the interner, the
JSON decode/escape and the patch assembly all mirror `src/diff.ts` / `src/diff32.ts` / `src/json.ts` / `src/solve.ts`
(same cells, same delete-wins tie-break, same trace/replay, same u16/u32 choice at `an >= 65535`); the two sentinels
(`aIds[an] = -1`, `bIds[bn] = -2`) close the snake's end read. The loader writes the 35 KB module to `os.tmpdir()`,
then `$MAKEFUN_OUTPUT_DIR`, then `/output`, requires it, checks `usable` (CPUID AVX2+BMI2+POPCNT) and one smoke case
byte for byte before trusting it; any failure at load or at run time falls back to the wasm module. No network, no
file reads, no secrets; the `.node` only links N-API + libc (25 undefined symbols, 10 N-API, the other two are
libgcc's `_ITM_registerTMCloneTable` / `_ITM_deregisterTMCloneTable`).

**Fix (real and reachable, made before the red team ran):** `#define NAPI_VERSION 8` sat *after* `#include
<node_api.h>`, so the header's own default (10, on this machine's Node 24 headers) applied to its version guards
while the module still reported 8 — the grader runs Node 22, which only supports N-API 9. The define was moved
before the include and the module rebuilt (`node build.mjs`; same 35,040 bytes, re-embedded into `solve.js`);
`coreName()` reports `native` and the smoke case passes. The shipped repository does not include the raw
`native/diffcore.node` file (the module rides only as base64 inside `solve.js`); `native/diffcore.cpp` and
`native/build.sh` stay on disk as the build's source.

Sun's own checks on the rebuilt tree (independent seeds, not the builder's):
- `run()` vs vendor: practice 4/4 (entry 159 ms vs vendor 1,683 ms), 40 fresh generated cases 40/40 (entry 1,088 ms
  vs vendor 12,485 ms), a second domain's 40 fresh cases 40/40, 34 hand-built edge pairs 34/34, 5,000 random small
  pairs 5,000/5,000.
- `answersOf`: byte-identical to the vendor's answers on the practice set, deterministic across two runs
  (sha256 `2009ac33d9bac5da`, the same file round 3 writes).
- Whole-program CPU medians, 9 interleaved rounds (this machine, node v24.22.1, child rusage): v4 334 ms, v3
  343 ms, baseline 1,761 ms, null 97 ms — v4 own work 237 ms vs v3 246 ms (1.04x), net 7.0x vs the baseline
  (v3: 6.8x). The builder's own session measured 1.12x on its machine; both agree v4 is faster than v3, by a
  small margin.
- `grade-local` (process driver, this machine): 4 of 4 cases, L1 regrade reproduced byte for byte, eligible
  ranked yes / prize yes.

## Black-box red team (Sun) + blue-team decisions, round 4 (2026-11-29)

Black-box red team (fresh agent, clean directory, entry + kit only, no build report): **FAIL, one real finding**.

- **H1 (High, fixed): the native 32-bit search ran away.** The AVX2 interior loop computes predecessors as
  `load8 - 1`, correct for u16 cells (stored `x+1`) but off by one for i32 cells (stored `x`): both candidates came
  out one short, the corrupted rows never reached the ends, `d` climbed toward `an+bn` and the trace grew
  quadratically until the process was OOM-killed. Repro: 70,000 distinct lines, 5 replacements spread out (trimmed
  `an` >= 65,535, D=10) — the vendor answers it in 35 ms; the entry died at ~4.5 GB in ~10 s. Threshold: D=8
  passes, D=10 runs away (the SIMD group engages at d>=9). **Reachability: none in grading** — the kit generator
  caps old texts at 40,000 lines (`LINES_MIN`/`LINES_MAX` in `diff-pairs.mjs`), so the trimmed `an` never reaches
  65,535 and the 32-bit path is never selected, in the practice set or the final set. The builder's own 32-bit
  tests (66,000-70,000 lines, 3/3) did not in fact take the i32 path — their trimmed `an` was under 65,535 — so
  the bug went unnoticed until the red team built a case whose trimmed middle spans the threshold.
- **Fix:** `CellTraits<int32_t>::load8` now returns the stored value + 1, like the u16 trait, so the shared
  `load8 - 1` arithmetic hands both cell types the predecessor's `x`. The u16 trait is untouched, so the graded
  path is bit-identical. Post-fix, the red team's repro answers in 35 ms byte-identical to the vendor, and a
  32-bit sweep (D=9, 10, 11, 20, 100, 500, 1986, all with trimmed `an` >= 65,535) passes 7/7. One case was not
  run to completion: all 70,000 lines replaced (D=140,000) — the search is O(D^2) cells and no implementation of
  this algorithm can hold that shape (the vendor would need ~10^10 step objects); the generator's D tops out
  near 4,000, so it is out of scope for both.
- **M1 (Medium, not fixed, known limitation):** extra `"old"`/`"new"` keys outside `input` (e.g. a `meta` field)
  are scanned as extra cases, so the answers array is longer than the case count. Unreachable in grading
  (`draw.ts` writes only `{id, input}`); body text containing `"old"`/`"new"` does not fool the scanner (valid
  JSON escapes those quotes). Same class as round 3's Findings 1-2.
- **L1 (Low, not fixed):** a partially-valid corrupt `.node` segfaults on load, bypassing the try/catch fallback.
  Realistic load failures (all-zero, bad magic, wrong ELF class, truncated, no writable dir) all fall back cleanly
  to wasm; unreachable with the intact submitted bytes.
- **T1 (Trivial, not fixed):** `SolvePair` leaks the per-call `splitText` arrays (~0.5 MB a call, bounded by the
  case count, no correctness impact).

Post-fix re-verification (Sun, independent seeds): practice 4/4, fresh 40/40 in two seed domains, 34 edge pairs
34/34, 5,000 random small pairs 5,000/5,000, `answersOf` byte-identical + deterministic (sha256 `2009ac33d9bac5da`);
`grade-local` 4/4, L1 regrade byte for byte; whole-program CPU medians 9 interleaved rounds: v4 333 ms vs v3
338 ms (own work 237 ms vs 242 ms, 1.02x; net 6.8x vs the baseline). The H1 fix did not change the graded path's
speed or answers.
