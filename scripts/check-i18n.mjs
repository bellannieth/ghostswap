// Fails if any t('…') string in the web app has no Chinese translation, or if a translation
// drops a {placeholder} the English text uses.
import { readFileSync } from 'node:fs';

const src = [
  'web/src/main.ts',
  'web/src/chain.ts',
  'web/src/wallets.ts',
  'web/src/tracks.ts',
  'web/src/launch.ts',
  'web/src/raise.ts',
  'web/src/permits.ts',
  'web/src/pay.ts',
]
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');
const i18n = readFileSync('web/src/i18n.ts', 'utf8');
const zhBlock = i18n.slice(i18n.indexOf('export const ZH'));

// Evaluate the dictionary literal (it is plain data).
const ZH = Function(`return ${zhBlock.slice(zhBlock.indexOf('{'), zhBlock.lastIndexOf('}') + 1)}`)();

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
const missing = [...keys].filter((k) => !(k in ZH));
const broken = [...keys].filter((k) => k in ZH && ph(k) !== ph(ZH[k]));
const unused = Object.keys(ZH).filter((k) => !keys.has(k));

for (const k of missing) console.error(`missing zh: ${JSON.stringify(k)}`);
for (const k of broken) console.error(`placeholder mismatch: ${JSON.stringify(k)}`);
for (const k of unused) console.warn(`unused zh: ${JSON.stringify(k)}`);
console.log(`${keys.size} strings, ${missing.length} missing, ${broken.length} placeholder mismatches`);
if (missing.length || broken.length) process.exit(1);
