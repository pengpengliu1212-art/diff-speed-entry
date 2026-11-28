// Builds solve.js from src/solve.ts: compiles the module with AssemblyScript and inlines its bytes as base64 into
// solve.js (which carries the wasm only as that constant). Run: npm i assemblyscript@0.28 && node build.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const wasm = join(here, 'build', 'diff.wasm');
mkdirSync(join(here, 'build'), { recursive: true });
execFileSync(
  process.execPath,
  [
    join(here, 'node_modules', 'assemblyscript', 'bin', 'asc.js'),
    join(here, 'src', 'solve.ts'),
    '--outFile', wasm,
    '--optimize',
    '--noAssert',
    '--runtime', 'stub',
    '--enable', 'simd',
    '--use', 'abort=',
  ],
  { stdio: 'inherit' },
);
const b64 = readFileSync(wasm).toString('base64');
const js = readFileSync(join(here, 'solve.js'), 'utf8');
if (!/const WASM_B64 = '[^']*';/.test(js)) throw new Error('solve.js has no WASM_B64 line');
writeFileSync(join(here, 'solve.js'), js.replace(/const WASM_B64 = '[^']*';/, `const WASM_B64 = '${b64}';`));
console.log(`wasm ${readFileSync(wasm).length} bytes, base64 ${b64.length} bytes`);
