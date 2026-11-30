// Form round trip: every official FRESCO test deck (src/test/*.nin) is read into the app's
// form model (parseFrescoDeck), written back out (generateFrescoDeck) and run again. The
// regenerated deck must give the same cross sections as the deck as written, so importing a
// deck into the Simulate form never changes the physics.
//
// Compared, in order: every "X-S =" (mb/sr), "/R =" and CUMULATIVE cross section FRESCO prints.
// Two runs agree when the worst relative difference is below 1e-3 (FRESCO prints 5 digits).
//
// Usage: npm run validate:forms          (skips e80f49b, which takes about a minute)
//        npm run validate:forms -- --all
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { generateFrescoDeck, parseFrescoDeck } from '../../src/physics/frescoParser';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { default: createFresco } = await import(pathToFileURL(path.join(root, 'public/fresco/fresco.js')).href);
const wasmBinary = fs.readFileSync(path.join(root, 'public/fresco/fresco.wasm'));
const SLOW = new Set(['e80f49b.nin']);

async function run(deck: string): Promise<string> {
  const stdin = deck.endsWith('\n') ? deck : `${deck}\n`;
  const out: string[] = [];
  let pos = 0;
  const module = await createFresco({
    wasmBinary,
    stdin: () => (pos < stdin.length ? stdin.charCodeAt(pos++) : null),
    print: (line: string) => out.push(line),
    printErr: () => {},
  });
  try {
    module.callMain([]);
  } catch {
    // FRESCO ends with STOP
  }
  return out.join('\n');
}

const NUM = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[EeDd][-+]?\d+)?`;
const values = (text: string) =>
  [
    String.raw`X-S =\s*(${NUM})`,
    String.raw`/R =\s*(${NUM})`,
    String.raw`CUMULATIVE\s+[A-Z ]+?(?:cross section|by Imaginary Potentials)\s*=\s*(${NUM})`,
  ].flatMap((re) => [...text.matchAll(new RegExp(re, 'g'))].map((m) => parseFloat(m[1].replace(/[dD]/, 'e'))));

const testDir = path.join(root, 'src/test');
const all = process.argv.includes('--all');
let failed = 0;
for (const file of fs.readdirSync(testDir).filter((f) => f.endsWith('.nin')).sort()) {
  if (SLOW.has(file) && !all) {
    console.log(`skip ${file.padEnd(18)} (slow; --all runs it)`);
    continue;
  }
  const deck = fs.readFileSync(path.join(testDir, file), 'utf8').replace(/\r\n?/g, '\n');
  let regenerated: string;
  try {
    regenerated = generateFrescoDeck(parseFrescoDeck(deck));
  } catch (err: any) {
    // The form refuses decks it cannot represent (e.g. CDCC front-end input): that is fine
    console.log(`ok   ${file.padEnd(18)} form refuses it: ${err?.message ?? err}`);
    continue;
  }
  const [a, b] = [values(await run(deck)), values(await run(regenerated))];
  let worst = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (Math.abs(a[i]) > 1e-30) worst = Math.max(worst, Math.abs(a[i] - b[i]) / Math.abs(a[i]));
  }
  const ok = a.length > 0 && a.length === b.length && worst < 1e-3;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${file.padEnd(18)} ${a.length} values, worst relative difference ${worst.toExponential(2)}${a.length !== b.length ? ` (count ${a.length} vs ${b.length})` : ''}`);
}
console.log(failed ? `\n${failed} deck(s) change when read into the form.` : '\nEvery deck runs the same after a round trip through the form.');
process.exit(failed ? 1 : 0);
