// Builds diffspeed-entry4's two cores and inlines the native one into solve.js:
//   native/build.sh  -> native/diffcore.node (g++ -O3 -mavx2 -mbmi -mbmi2 -mpopcnt, stripped)
//   node build.mjs   -> solve.js's NATIVE_B64 replaced with that file's bytes
// The wasm core (solve-wasm.js) is left as it is: its bytes are round 3's build. Rebuilding it needs
// `npm i assemblyscript@0.28`; the command is kept here for the record.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, 'build'), { recursive: true });

// 1. the native module
execFileSync(join(here, 'native', 'build.sh'), { stdio: 'inherit' });
const node = readFileSync(join(here, 'native', 'diffcore.node'));
const b64 = node.toString('base64');

// 2. into solve.js
const solvePath = join(here, 'solve.js');
let js = readFileSync(solvePath, 'utf8');
if (!/const NATIVE_B64 = '[^']*';/.test(js)) throw new Error('solve.js has no NATIVE_B64 line');
js = js.replace(/const NATIVE_B64 = '[^']*';/, `const NATIVE_B64 = '${b64}';`);
writeFileSync(solvePath, js);

console.log(`diffcore.node ${node.length} bytes, base64 ${b64.length} bytes; solve.js ${statSync(solvePath).size} bytes`);
console.log('wasm core (solve-wasm.js) rebuild, for the record:');
console.log('  npm i assemblyscript@0.28 && node node_modules/assemblyscript/bin/asc.js src/solve.ts --outFile build/diff.wasm --optimize --noAssert --runtime stub --enable simd --use abort=');
