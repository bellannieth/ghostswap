// Fails if any t('…') string in the web app is missing from a language file in web/src/locales,
// or if a translation drops a {placeholder} the English text uses.
import { readFileSync, readdirSync } from 'node:fs';

const src = [
  'web/src/main.ts',
  'web/src/chain.ts',
  'web/src/wallets.ts',
  'web/src/tracks.ts',
  'web/src/launch.ts',
  'web/src/raise.ts',
  'web/src/permits.ts',
  'web/src/pay.ts',
  'web/src/home.ts',
  'web/src/start.ts',
  'web/src/route.ts',
]
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');
const dir = 'web/src/locales';
const locales = Object.fromEntries(
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => [f.replace('.json', ''), JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'))]),
);

const keys = new Set();
// t('...') / t("...") with the first argument a single string literal, possibly on the next line.
const re = /\bt[x]?\(\s*(['"])((?:\\.|(?!\1).)*)\1/gs;
for (const m of src.matchAll(re)) keys.add(Function(`return ${m[1]}${m[2]}${m[1]}`)());
// BATCH_STATE and batchStatus keys are passed to t() indirectly.
for (const k of [
  'Open',
  'Closing',
  'Settled',
  'Cancelled',
  'Claimed',
  'Sealed · waiting',
  'Settling',
  'Ready to claim',
])
  keys.add(k);

const ph = (s) =>
  [...s.matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1])
    .sort()
    .join(',');
let bad = 0;
for (const [l, D] of Object.entries(locales)) {
  const missing = [...keys].filter((k) => !(k in D));
  const broken = [...keys].filter((k) => k in D && ph(k) !== ph(D[k]));
  const unused = Object.keys(D).filter((k) => !keys.has(k));
  for (const k of missing) console.error(`missing ${l}: ${JSON.stringify(k)}`);
  for (const k of broken) console.error(`placeholder mismatch ${l}: ${JSON.stringify(k)}`);
  for (const k of unused) console.warn(`unused ${l}: ${JSON.stringify(k)}`);
  console.log(`${l}: ${keys.size} strings, ${missing.length} missing, ${broken.length} placeholder mismatches`);
  bad += missing.length + broken.length;
}
if (bad) process.exit(1);
