// English is the source text and the lookup key. Each other language is a JSON dictionary in
// ./locales, loaded on demand so visitors download only the language they read.
// `npm run i18n:check` fails if any t('…') string in the app is missing from any dictionary.

export type Lang = 'en' | 'zh' | 'ko' | 'es' | 'zh-TW' | 'vi' | 'ja';

/** In the order the language menu shows them. `html` is the BCP 47 tag set on <html lang>. */
export const LANGS: { id: Lang; name: string; flag: string; html: string }[] = [
  { id: 'en', name: 'English', flag: '🇺🇸', html: 'en' },
  { id: 'zh', name: '简体中文', flag: '🇨🇳', html: 'zh-CN' },
  { id: 'ko', name: '한국어', flag: '🇰🇷', html: 'ko' },
  { id: 'es', name: 'Español', flag: '🇪🇸', html: 'es' },
  { id: 'zh-TW', name: '繁體中文', flag: '🇭🇰', html: 'zh-Hant' },
  { id: 'vi', name: 'Tiếng Việt', flag: '🇻🇳', html: 'vi' },
  { id: 'ja', name: '日本語', flag: '🇯🇵', html: 'ja' },
];

const STORE = 'ghostswap:lang';
const files = import.meta.glob<Record<string, string>>('./locales/*.json', { import: 'default' });

function detect(): Lang {
  try {
    const saved = localStorage.getItem(STORE) as Lang | null;
    if (saved && LANGS.some((l) => l.id === saved)) return saved;
  } catch {
    /* storage unavailable */
  }
  const n = navigator.language || 'en';
  if (/^zh[-_](tw|hk|mo|hant)/i.test(n)) return 'zh-TW';
  const base = n.slice(0, 2).toLowerCase();
  return (LANGS.find((l) => l.id === base)?.id as Lang | undefined) ?? 'en';
}

export let lang: Lang = 'en';
let dict: Record<string, string> = {};

/** Switches language; resolves once its dictionary is loaded. Falls back to English if it can't load. */
export async function setLang(l: Lang): Promise<void> {
  try {
    localStorage.setItem(STORE, l);
  } catch {
    /* storage unavailable */
  }
  let d: Record<string, string> = {};
  if (l !== 'en') {
    try {
      d = await files[`./locales/${l}.json`]();
    } catch {
      l = 'en';
    }
  }
  lang = l;
  dict = d;
  document.documentElement.lang = LANGS.find((x) => x.id === l)!.html;
}

/** Resolves when the visitor's language is ready; render after this. */
export const ready = setLang(detect());

type Vars = Record<string, string | number | bigint>;

/** Translates `s` and fills `{name}` placeholders from `vars`. */
export function t(s: string, vars?: Vars): string {
  let out = dict[s] ?? s;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  return out;
}
