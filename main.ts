// diffspeed-entry's driver, in the harness's program/v1 shape (the house baseline's main.ts is the same driver): the
// harness runs `node /bot/main.ts` (node22). It reads /input/cases.json (a JSON array of {id, input}) and writes
// /output/answers.json: a JSON array of the answers, one per case and in the cases' order. Outside a container
// MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR stand in for /input and /output.
//
// The cases are answered by solve.js without either JSON going through a JavaScript string or object: the module finds
// each case's "old"/"new" string in these very bytes, decodes it as it scans, and writes the answers as JSON itself
// (solve.js's answersOf). JSON.parse of the same file costs ~25 ms of a run's CPU and JSON.stringify of the answers
// ~8 ms; both are gone here, and so is the copy of the texts that JSON.parse's strings would need.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// V8's incremental marking off, set before solve.js is imported so all of its work runs under it (the rules: the house
// baseline runs with --no-incremental-marking, and an entry may tune V8's flags too).
setFlagsFromString('--no-incremental-marking');
// The search is one wasm module compiled once and called four times: compiling it straight to optimized code beats
// running the first case in V8's baseline compiler and tiering up part way through. A runtime that does not know the
// flag keeps its default.
try {
  setFlagsFromString('--no-liftoff');
} catch {
  /* no such flag here: the default tier-up stands */
}

/** solve.js, imported by its URL (a .js module carries no types) and typed by its contract. */
const { answersOf } = (await import(new URL('./solve.js', import.meta.url).href)) as {
  answersOf: (casesJson: Buffer) => Buffer;
};

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const casesJson = readFileSync(join(INPUT_DIR, 'cases.json')); // the bytes, not a decoded string
writeFileSync(join(OUTPUT_DIR, 'answers.json'), answersOf(casesJson));
