// In-app docs: the whitepaper, rendered from WHITEPAPER.md at build time.
// The markdown is our own file, bundled with the site, so nothing is fetched at runtime.
import { marked } from 'marked';
import whitepaper from '../../WHITEPAPER.md?raw';

/** GitHub-style heading slug, so the whitepaper's table of contents links keep working. */
const slug = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');

let html: string | undefined;

/** The whitepaper as HTML, with ids on every heading. Rendered once, then cached. */
export function docsHtml(): string {
  if (html !== undefined) return html;
  const tpl = document.createElement('template');
  tpl.innerHTML = marked.parse(whitepaper, { async: false, gfm: true });
  tpl.content.querySelectorAll('h1, h2, h3, h4').forEach((h) => {
    h.id = `doc-${slug(h.textContent ?? '')}`;
  });
  // Tables can be wider than a phone: let them scroll inside their own box.
  tpl.content.querySelectorAll('table').forEach((t) => {
    const wrap = document.createElement('div');
    wrap.className = 'doc-table';
    t.replaceWith(wrap);
    wrap.append(t);
  });
  // Links leaving the page open in a new tab.
  tpl.content.querySelectorAll<HTMLAnchorElement>('a[href^="http"]').forEach((a) => {
    a.target = '_blank';
    a.rel = 'noopener';
  });
  html = tpl.innerHTML;
  return html;
}

/** In-page links (the table of contents) scroll instead of changing the route. */
export function bindDocs(root: HTMLElement) {
  root.querySelectorAll<HTMLAnchorElement>('.doc a[href^="#"]').forEach((a) =>
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      const id = `doc-${decodeURIComponent(a.getAttribute('href')!.slice(1))}`;
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }),
  );
}
