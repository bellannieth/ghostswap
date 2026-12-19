// Ghost Route: sends the app's own network requests (BNB Chain RPC, the Zama relayer, AnomaPay) through the Nym
// mixnet with mix-fetch, so the servers that answer them see a Nym exit's address instead of the user's.
//
// This module is imported before anything else that talks to the network. It wraps `window.fetch` (which viem, the
// Zama SDK and Ghost Pay all use) and watches the other ways a page can reach a server (WebSocket, XHR, EventSource,
// sendBeacon), so every flow is counted. Three modes:
//   off     nothing is routed; flows are still listed, so you can see what leaks
//   mixnet  cross-site requests go through the mixnet; if the mixnet can't carry one, it goes direct and is counted
//   strict  cross-site requests go through the mixnet or not at all; every other channel is blocked
// The mode is fixed for the life of the page (changing it reloads), so strict covers every request from the first.
import { t } from './i18n';

// Marks strings for the i18n check; they are translated where they are shown.
const tx = (s: string) => s;

export type RouteMode = 'off' | 'mixnet' | 'strict';

const STORE = 'ghostswap:route';

function readMode(): RouteMode {
  try {
    const m = localStorage.getItem(STORE);
    if (m === 'mixnet' || m === 'strict') return m;
  } catch {
    /* storage unavailable */
  }
  return 'off';
}

export const MODE: RouteMode = readMode();
export const ROUTED = MODE !== 'off';

/** Per-request timeout for RPC clients. The first request after the tunnel comes up can take tens of seconds. */
export const REQUEST_TIMEOUT = ROUTED ? 60_000 : 10_000;

export function setRouteMode(m: RouteMode) {
  if (m === MODE) return;
  try {
    localStorage.setItem(STORE, m);
  } catch {
    /* storage unavailable: the reload keeps the old mode */
  }
  location.reload();
}

// ---------------------------------------------------------------- flows

export type Channel = 'fetch' | 'websocket' | 'xhr' | 'eventsource' | 'beacon';

export type Flow = {
  host: string;
  channel: Channel;
  /** English label, translated when shown. */
  label: string;
  /** Same site as the page (or a local node): it already knows the user's address, so it is not routed. */
  site: boolean;
  mixnet: number;
  direct: number;
  blocked: number;
  failed: number;
  /** Latency of the last requests through the mixnet, in ms. */
  ms: number[];
};

const flows = new Map<string, Flow>();
const listeners = new Set<() => void>();
let emitQueued = false;

export function onRouteChange(fn: () => void) {
  listeners.add(fn);
}

function emit() {
  if (emitQueued) return;
  emitQueued = true;
  queueMicrotask(() => {
    emitQueued = false;
    listeners.forEach((fn) => fn());
  });
}

export function flowList(): Flow[] {
  return [...flows.values()].sort((a, b) => Number(a.site) - Number(b.site) || a.label.localeCompare(b.label));
}

/** What a host is to this app. Labels stay in English here and are translated where they are shown. */
function labelFor(host: string): string {
  const h = host.toLowerCase();
  if (h.includes('sepolia')) return tx('Sepolia RPC (FHE key check)');
  if (/bsc-testnet|prebsc|bsc-testnet-rpc/.test(h)) return tx('BSC Testnet RPC');
  if (/bsc|bnbchain|binance\.org/.test(h)) return tx('BNB Chain RPC');
  if (/^relayer\..*zama\.(org|cloud)$/.test(h)) return tx('Zama relayer');
  if (h === 'pay.v2.prod.heliax.app') return tx('AnomaPay backend and prover');
  if (h === 'galileo.v2.prod.heliax.app') return tx('AnomaPay indexer');
  if (/(^|\.)(googleapis|gstatic)\.com$/.test(h)) return tx('Web fonts');
  if (h === 'api.ipify.org' || h === 'icanhazip.com' || h === 'checkip.amazonaws.com') return tx('IP check');
  return h;
}

function isSite(u: URL): boolean {
  if (u.protocol === 'data:' || u.protocol === 'blob:') return true;
  return u.host === location.host || u.hostname === '127.0.0.1' || u.hostname === 'localhost';
}

function flow(u: URL, channel: Channel): Flow {
  const key = `${channel} ${u.host}`;
  let f = flows.get(key);
  if (!f) {
    f = {
      host: u.host,
      channel,
      label: isSite(u) ? tx('This site') : labelFor(u.hostname),
      site: isSite(u),
      mixnet: 0,
      direct: 0,
      blocked: 0,
      failed: 0,
      ms: [],
    };
    flows.set(key, f);
  }
  return f;
}

/** Thrown when strict mode stops a request that could not go through the mixnet. */
export class RouteBlockedError extends Error {
  constructor(host: string) {
    super(t('Blocked by Ghost Route strict mode: {host} could not be reached through the Nym mixnet.', { host }));
    this.name = 'RouteBlockedError';
  }
}

// ---------------------------------------------------------------- tunnel

type MixFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export const tunnel = {
  state: 'idle' as 'idle' | 'connecting' | 'ready' | 'failed',
  error: '',
  setupMs: 0,
};

let tunnelP: Promise<MixFetch> | undefined;

/**
 * Starts the Nym tunnel once per page. The SDK (about 18 MB with its WebAssembly) loads only here.
 * A failed start is not retried on its own: the SDK can't restart without a reload, and strict mode must fail fast.
 */
export function startTunnel(): Promise<MixFetch> {
  tunnelP ??= (async () => {
    tunnel.state = 'connecting';
    emit();
    const t0 = performance.now();
    try {
      const sdk = await import('@nymproject/mix-fetch');
      await sdk.setupMixTunnel();
      tunnel.state = 'ready';
      tunnel.setupMs = Math.round(performance.now() - t0);
      emit();
      return sdk.mixFetch as MixFetch;
    } catch (e) {
      tunnel.state = 'failed';
      tunnel.error = e instanceof Error ? e.message : String(e);
      emit();
      throw e;
    }
  })();
  return tunnelP;
}

// ---------------------------------------------------------------- fetch

const nativeFetch: typeof fetch = globalThis.fetch.bind(globalThis);

function urlOf(input: RequestInfo | URL): URL | undefined {
  try {
    return new URL(input instanceof Request ? input.url : String(input), location.href);
  } catch {
    return undefined;
  }
}

/**
 * Whether a request can be sent again after the mixnet failed on it: reads, and JSON-RPC calls (a read again, or the
 * same signed transaction again). Anything else may already have reached the server, so it is not repeated.
 */
function repeatable(method: string, body: BodyInit | null | undefined): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  return typeof body === 'string' && body.includes('"jsonrpc"');
}

const ms = (t0: number) => Math.round(performance.now() - t0);

function noteMs(f: Flow, v: number) {
  f.ms.push(v);
  if (f.ms.length > 20) f.ms.shift();
}

async function routedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = urlOf(input);
  if (!url) return nativeFetch(input, init);
  const f = flow(url, 'fetch');
  if (f.site || MODE === 'off') {
    f.direct++;
    emit();
    return nativeFetch(input, init);
  }

  // A Request body can be read once: keep a copy for a direct retry.
  const spare = input instanceof Request ? input.clone() : input;
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const direct = () => {
    f.direct++;
    emit();
    return nativeFetch(spare, init);
  };

  let mixFetch: MixFetch;
  try {
    mixFetch = await startTunnel();
  } catch {
    // Nothing was sent through the mixnet.
    if (MODE === 'strict') {
      f.blocked++;
      emit();
      throw new RouteBlockedError(url.host);
    }
    return direct();
  }

  const t0 = performance.now();
  try {
    const res = await mixFetch(input, init);
    f.mixnet++;
    noteMs(f, ms(t0));
    emit();
    return res;
  } catch (e) {
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    f.failed++;
    emit();
    if (signal?.aborted || MODE === 'strict' || !repeatable(method, init?.body)) throw e;
    return direct();
  }
}

// ---------------------------------------------------------------- other channels

/** Counts a request on a channel the mixnet can't carry; in strict mode, refuses it. Returns false if refused. */
function other(raw: string | URL, channel: Channel): boolean {
  const url = urlOf(raw);
  if (!url) return true;
  const f = flow(url, channel);
  if (MODE === 'strict' && !f.site) {
    f.blocked++;
    emit();
    return false;
  }
  f.direct++;
  emit();
  return true;
}

function wsUrl(raw: string | URL): string {
  // WebSocket URLs use ws(s):; compare hosts the same way as for fetch.
  return String(raw).replace(/^ws(s?):/i, 'http$1:');
}

function install() {
  window.fetch = routedFetch;

  const NativeWS = window.WebSocket;
  window.WebSocket = new Proxy(NativeWS, {
    construct(target, args: [string | URL, (string | string[])?]) {
      if (!other(wsUrl(args[0]), 'websocket')) throw new RouteBlockedError(String(args[0]));
      return Reflect.construct(target, args);
    },
  });

  if (window.EventSource) {
    window.EventSource = new Proxy(window.EventSource, {
      construct(target, args: [string | URL, EventSourceInit?]) {
        if (!other(args[0], 'eventsource')) throw new RouteBlockedError(String(args[0]));
        return Reflect.construct(target, args);
      },
    });
  }

  const open = XMLHttpRequest.prototype.open as (this: XMLHttpRequest, ...a: unknown[]) => void;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...a: unknown[]) {
    if (!other(a[1] as string, 'xhr')) throw new RouteBlockedError(String(a[1]));
    return open.apply(this, a);
  } as typeof XMLHttpRequest.prototype.open;

  if (navigator.sendBeacon) {
    const beacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (u: string | URL, data?: BodyInit | null) => other(u, 'beacon') && beacon(u, data);
  }

  // Warm the tunnel up now so the first RPC call doesn't wait for all of it.
  if (ROUTED) startTunnel().catch(() => {});
}

install();

// ---------------------------------------------------------------- report

/** The three flows the report times, plus the IP check. Same endpoints the app itself calls. */
const PROBES: { label: string; url: string; init?: RequestInit }[] = [
  {
    label: tx('BSC Testnet RPC'),
    url: 'https://bsc-testnet-rpc.publicnode.com',
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}',
    },
  },
  { label: tx('Zama relayer'), url: 'https://relayer.testnet.zama.org/v2/keyurl' },
  { label: tx('AnomaPay backend and prover'), url: 'https://pay.v2.prod.heliax.app/configuration/all' },
];
/**
 * IP echo services, tried in order until one answers. A service can be slow or refuse a mixnet exit, so no single one
 * may hold up the report. The last one sends no CORS header, so a browser can read it only through the mixnet.
 */
const IP_SERVICES: { url: string; direct: boolean }[] = [
  { url: 'https://api.ipify.org?format=json', direct: true },
  { url: 'https://icanhazip.com/', direct: true },
  { url: 'https://checkip.amazonaws.com/', direct: false },
];
const RUNS = 3;
/** Longest wait for one measured request, so a request the mixnet drops can't stall the report. */
const PROBE_TIMEOUT = 30_000;

export type Timing = { label: string; host: string; direct: number[]; mixnet: number[]; status: string };

export type Report = {
  at: string;
  mode: RouteMode;
  tunnelSetupMs: number;
  /** null: not measured (strict mode skips direct requests) or failed, see notes. */
  ip: { direct: string | null; mixnet: string | null };
  timings: Timing[];
  flows: Flow[];
  notes: string[];
};

export const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/**
 * One measured request with a hard deadline. The signal cancels a direct request; the race also ends the wait on a
 * mixnet request, which keeps running inside the tunnel even when its signal aborts.
 */
function probe(f: MixFetch | typeof fetch, url: string, init?: RequestInit): Promise<Response> {
  const signal = AbortSignal.timeout(PROBE_TIMEOUT);
  const deadline = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }),
  );
  return Promise.race([f(url, { ...init, signal }), deadline]);
}

async function timed(f: MixFetch | typeof fetch, url: string, init?: RequestInit): Promise<[number, Response]> {
  const t0 = performance.now();
  const res = await probe(f, url, init);
  await res.arrayBuffer();
  return [ms(t0), res];
}

const IP_RE = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]{2,39})$/i;

/** Reads an IP echo answer: `{"ip": "…"}` or the address as plain text. */
function parseIp(text: string): string | undefined {
  let v = text.trim();
  try {
    v = String((JSON.parse(v) as { ip?: unknown }).ip ?? '');
  } catch {
    /* plain text */
  }
  return IP_RE.test(v) ? v : undefined;
}

/** Asks the IP echo services in turn; returns the first address and records why the others failed. */
async function ipVia(
  f: MixFetch | typeof fetch,
  viaMixnet: boolean,
  fail: (msg: string) => void,
): Promise<string | null> {
  for (const svc of IP_SERVICES) {
    if (!viaMixnet && !svc.direct) continue;
    const host = new URL(svc.url).host;
    try {
      const r = await probe(f, svc.url);
      const ip = parseIp(await r.text());
      if (ip) return ip;
      fail(`${host}: HTTP ${r.status}, no address in the answer`);
    } catch (e) {
      fail(`${host}: ${errText(e)}`);
    }
  }
  return null;
}

function errText(e: unknown): string {
  if (e instanceof DOMException && e.name === 'TimeoutError') return `no answer in ${PROBE_TIMEOUT / 1000} s`;
  return e instanceof Error ? e.message : String(e);
}

/**
 * Measures what the routing changes: the source IP the servers see with and without the mixnet, and the latency of the
 * three main flows both ways. The direct requests show the user's address to those servers, so strict mode skips them.
 */
export async function runReport(step: (msg: string) => void): Promise<Report> {
  const notes: string[] = [];
  const err = errText;
  const doDirect = MODE !== 'strict';
  if (!doDirect) notes.push(t('Strict mode: direct requests were skipped, so only mixnet numbers are shown.'));

  step(t('Starting the Nym tunnel…'));
  const mixFetch = await startTunnel();

  const ip = { direct: null as string | null, mixnet: null as string | null };
  if (doDirect) {
    step(t('Checking your IP address directly…'));
    ip.direct = await ipVia(nativeFetch, false, (m) => notes.push(`IP check (direct): ${m}`));
  }
  step(t('Checking your IP address through the mixnet…'));
  ip.mixnet = await ipVia(mixFetch, true, (m) => notes.push(`IP check (mixnet): ${m}`));

  const timings: Timing[] = [];
  for (const p of PROBES) {
    const row: Timing = { label: p.label, host: new URL(p.url).host, direct: [], mixnet: [], status: '' };
    for (let i = 0; i < RUNS; i++) {
      step(t('Timing {flow} ({n} of {total})…', { flow: t(p.label), n: i + 1, total: RUNS }));
      if (doDirect)
        await timed(nativeFetch, p.url, p.init).then(
          ([v]) => row.direct.push(v),
          (e) => notes.push(`${p.label} (direct): ${err(e)}`),
        );
      await timed(mixFetch, p.url, p.init).then(
        ([v, res]) => {
          row.mixnet.push(v);
          row.status = String(res.status);
        },
        (e) => notes.push(`${p.label} (mixnet): ${err(e)}`),
      );
    }
    timings.push(row);
  }

  return {
    at: new Date().toISOString(),
    mode: MODE,
    tunnelSetupMs: tunnel.setupMs,
    ip,
    timings,
    flows: flowList().map((f) => ({ ...f, ms: [...f.ms] })),
    notes,
  };
}

const fmtMs = (v: number) => (Number.isNaN(v) ? '—' : `${v.toLocaleString('en-US')} ms`);

/** The report as Markdown, in English so it can be pasted anywhere. */
export function reportMarkdown(r: Report): string {
  const lines = [
    '# Ghost Route report',
    '',
    `- Time: ${r.at}`,
    `- Mode: ${r.mode}`,
    `- Nym tunnel setup: ${fmtMs(r.tunnelSetupMs || NaN)}`,
    '',
    '## Source IP seen by servers',
    '',
    '| Route | IP |',
    '| --- | --- |',
    `| Direct | ${r.ip.direct ?? 'not measured'} |`,
    `| Nym mixnet | ${r.ip.mixnet ?? 'not measured'} |`,
    '',
    `## Latency (median of ${RUNS})`,
    '',
    '| Flow | Host | Direct | Nym mixnet |',
    '| --- | --- | --- | --- |',
    ...r.timings.map((x) => `| ${x.label} | ${x.host} | ${fmtMs(median(x.direct))} | ${fmtMs(median(x.mixnet))} |`),
    '',
    '## Every flow this page opened',
    '',
    '| Flow | Host | Channel | Mixnet | Direct | Blocked | Failed |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...r.flows.map(
      (f) => `| ${f.label} | ${f.host} | ${f.channel} | ${f.mixnet} | ${f.direct} | ${f.blocked} | ${f.failed} |`,
    ),
    '',
    '## Not routed by Ghost Route',
    '',
    '- The page itself and its web fonts load before Ghost Route starts.',
    '- Transactions you sign are sent by your wallet through its own RPC.',
    '- The Nym client contacts the Nym API and its entry gateway directly. That shows you use Nym, not what you do.',
  ];
  if (r.notes.length) lines.push('', '## Notes', '', ...r.notes.map((n) => `- ${n}`));
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- view

export type RouteCtx = {
  render(): void;
  toast(html: string, kind?: '' | 'err', ms?: number): HTMLElement;
  esc(s: string): string;
};

export function createRouteModule(ctx: RouteCtx) {
  const { esc } = ctx;
  const R = { running: false, step: '', report: undefined as Report | undefined, error: '' };
  let onPage = false;

  // Repaint the page when flows change, at most twice a second, and only while it is open.
  // Elsewhere, repaint only when the tunnel changes state, for the header pill.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastState = tunnel.state;
  onRouteChange(() => {
    if (!onPage && tunnel.state !== lastState && !(document.activeElement instanceof HTMLInputElement)) {
      lastState = tunnel.state;
      return ctx.render();
    }
    lastState = tunnel.state;
    if (!onPage || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (onPage && !(document.activeElement instanceof HTMLInputElement)) ctx.render();
    }, 500);
  });

  const MODES: { id: RouteMode; name: string; text: string }[] = [
    {
      id: 'off',
      name: tx('Off'),
      text: tx('Requests go straight to each server, which sees your IP address. Flows are still listed below.'),
    },
    {
      id: 'mixnet',
      name: tx('Mixnet'),
      text: tx(
        'Requests go through the Nym mixnet. If the mixnet can’t carry one, it goes direct and is counted as direct.',
      ),
    },
    {
      id: 'strict',
      name: tx('Strict'),
      text: tx(
        'Requests go through the Nym mixnet or not at all. WebSockets and other direct channels are blocked, so some wallets that connect by QR code won’t work.',
      ),
    },
  ];

  function tunnelLine(): string {
    if (tunnel.state === 'ready')
      return `<span class="stamp ok">${t('Connected')}</span> <span class="muted">${t('Tunnel up in {t}', { t: fmtMs(tunnel.setupMs) })}</span>`;
    if (tunnel.state === 'connecting')
      return `<span class="stamp">${t('Connecting')}</span> <span class="muted">${t('Finding a gateway and an exit. This can take up to a minute.')}</span>`;
    if (tunnel.state === 'failed')
      return `<span class="stamp err">${t('Failed')}</span> <span class="muted">${esc(tunnel.error)}</span> <button class="btn ghost sm" data-act="route-retry">${t('Reload and retry')}</button>`;
    return `<span class="stamp ink">${t('Not started')}</span>`;
  }

  function modeCard(): string {
    const cur = MODES.find((m) => m.id === MODE)!;
    return `<section class="card">
      <h2>${t('Routing')}</h2>
      <div class="seg" role="group" aria-label="${t('Routing')}">${MODES.map(
        (m) => `<button data-route="${m.id}" aria-pressed="${m.id === MODE}">${t(m.name)}</button>`,
      ).join('')}</div>
      <p class="hint">${t(cur.text)}</p>
      <p class="hint">${t('Changing the mode reloads the page, so the new mode covers every request from the start.')}</p>
      <div class="route-tunnel">${t('Nym tunnel')}: ${tunnelLine()}</div>
    </section>`;
  }

  function flowsCard(): string {
    const list = flowList();
    const rows = list
      .map((f) => {
        const route = f.site
          ? `<span class="muted">${t('Not routed (same site)')}</span>`
          : [
              f.mixnet ? `<span class="route-ok">${t('{n} mixnet', { n: f.mixnet })}</span>` : '',
              f.direct ? `<span class="route-bad">${t('{n} direct', { n: f.direct })}</span>` : '',
              f.blocked ? `<span class="route-blocked">${t('{n} blocked', { n: f.blocked })}</span>` : '',
              f.failed ? `<span class="muted">${t('{n} failed', { n: f.failed })}</span>` : '',
            ]
              .filter(Boolean)
              .join(' · ') || '—';
        return `<tr><td>${esc(t(f.label))}<div class="muted mono route-host">${esc(f.host)}${f.channel === 'fetch' ? '' : ` · ${f.channel}`}</div></td><td>${route}</td><td class="num">${f.ms.length ? fmtMs(median(f.ms)) : '—'}</td></tr>`;
      })
      .join('');
    const leaks = list.filter((f) => !f.site && f.direct).length;
    const summary = !list.length
      ? ''
      : MODE === 'off'
        ? `<p class="hint err">${t('Ghost Route is off: every flow above shows your IP address to its server.')}</p>`
        : leaks
          ? `<p class="hint err">${t('{n} flows went direct. Turn on Strict to block them.', { n: leaks })}</p>`
          : `<p class="hint">${t('No request left this page outside the mixnet.')}</p>`;
    return `<section class="card">
      <h2>${t('Every flow this page opened')}</h2>
      ${
        rows
          ? `<div style="overflow-x:auto"><table class="ledger route-table"><thead><tr><th>${t('Flow')}</th><th>${t('Route')}</th><th>${t('Latency')}</th></tr></thead><tbody>${rows}</tbody></table></div>`
          : `<p class="empty">${t('No requests yet.')}</p>`
      }
      ${summary}
      <h3 class="route-sub">${t('Not routed by Ghost Route')}</h3>
      <ul class="route-limits">
        <li>${t('The page itself and its web fonts, which load before Ghost Route starts.')}</li>
        <li>${t('Transactions you sign: your wallet sends them through its own RPC.')}</li>
        <li>${t('The Nym client’s own connections to the Nym API and its entry gateway. They show that you use Nym, not what you do.')}</li>
      </ul>
    </section>`;
  }

  function reportCard(): string {
    const r = R.report;
    const ipRow = (name: string, v: string | null) => `<div><small>${name}</small><b>${v ? esc(v) : '—'}</b></div>`;
    const body = r
      ? `<div class="kv route-ip">${ipRow(t('Your IP, direct'), r.ip.direct)}${ipRow(t('Your IP, through Nym'), r.ip.mixnet)}</div>
        ${
          r.ip.direct && r.ip.mixnet
            ? `<p class="hint">${r.ip.direct === r.ip.mixnet ? `<span class="route-bad">${t('Both are the same: the mixnet did not hide your address.')}</span>` : t('Servers reached through Nym see the second address, not yours.')}</p>`
            : ''
        }
        <div style="overflow-x:auto;margin-top:12px"><table class="ledger route-table"><thead><tr><th>${t('Flow')}</th><th>${t('Direct')}</th><th>${t('Nym mixnet')}</th></tr></thead><tbody>${r.timings
          .map(
            (x) =>
              `<tr><td>${esc(t(x.label))}<div class="muted mono route-host">${esc(x.host)}</div></td><td class="num">${fmtMs(median(x.direct))}</td><td class="num">${fmtMs(median(x.mixnet))}</td></tr>`,
          )
          .join('')}</tbody></table></div>
        <p class="hint">${t('Median of {n} requests each. Tunnel setup took {t}.', { n: RUNS, t: fmtMs(r.tunnelSetupMs || NaN) })}</p>
        ${r.notes.length ? `<ul class="route-limits">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
        <div class="route-actions">
          <button class="btn ghost sm" data-act="route-copy">${t('Copy as Markdown')}</button>
          <button class="btn ghost sm" data-act="route-json">${t('Download JSON')}</button>
        </div>`
      : `<p class="hint">${
          MODE === 'strict'
            ? t(
                'Measures your IP address and the latency of three flows through the mixnet. Strict mode skips the direct comparison.',
              )
            : t(
                'Compares the IP address servers see and the latency of three flows, direct and through the mixnet. The direct requests show your IP address to those servers.',
              )
        }</p>`;
    return `<section class="card" aria-live="polite">
      <h2>${t('Routing report')}</h2>
      ${body}
      ${R.error ? `<p class="hint err">${esc(R.error)}</p>` : ''}
      <button class="btn big" data-act="route-run" ${R.running ? 'disabled' : ''}>${R.running ? `<span class="spin"></span>${esc(R.step)}` : r ? t('Run again') : t('Run the report')}</button>
    </section>`;
  }

  function appView(): string {
    onPage = true;
    return `<div class="grid">
      <div class="stack">${modeCard()}${reportCard()}</div>
      <div class="stack">${flowsCard()}</div>
    </div>`;
  }

  async function run() {
    R.running = true;
    R.error = '';
    R.step = '';
    ctx.render();
    try {
      // Show how long the current step has run, so a slow mixnet request doesn't look frozen.
      let since = Date.now();
      const paint = () => {
        const btn = document.querySelector('[data-act="route-run"]');
        const secs = Math.floor((Date.now() - since) / 1000);
        if (btn) btn.innerHTML = `<span class="spin"></span>${esc(R.step)}${secs >= 3 ? ` ${secs} s` : ''}`;
      };
      const ticker = setInterval(paint, 1000);
      try {
        R.report = await runReport((s) => {
          R.step = s;
          since = Date.now();
          paint();
        });
      } finally {
        clearInterval(ticker);
      }
    } catch (e) {
      R.error = t('The report could not run: {e}', { e: e instanceof Error ? e.message : String(e) });
    }
    R.running = false;
    ctx.render();
  }

  function bind(root: HTMLElement) {
    root
      .querySelectorAll<HTMLElement>('[data-route]')
      .forEach((el) => el.addEventListener('click', () => setRouteMode(el.dataset.route as RouteMode)));
    root.querySelector('[data-act="route-retry"]')?.addEventListener('click', () => location.reload());
    root.querySelector('[data-act="route-run"]')?.addEventListener('click', () => {
      if (!R.running) run();
    });
    root.querySelector('[data-act="route-copy"]')?.addEventListener('click', () => {
      if (!R.report) return;
      navigator.clipboard.writeText(reportMarkdown(R.report)).then(
        () => ctx.toast(t('Report copied.')),
        () => ctx.toast(t('Could not copy. Download the JSON instead.'), 'err'),
      );
    });
    root.querySelector('[data-act="route-json"]')?.addEventListener('click', () => {
      if (!R.report) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(R.report, null, 2)], { type: 'application/json' }));
      a.download = `ghost-route-report-${R.report.at.slice(0, 19).replace(/[:T]/g, '-')}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }

  /** Call on every render that is not this page. */
  function leave() {
    onPage = false;
  }

  /** Header pill: shows the mode on every page and links here. */
  function pill(): string {
    if (MODE === 'off') return '';
    const cls = tunnel.state === 'ready' ? '' : tunnel.state === 'failed' ? 'bad' : 'wait';
    return `<a class="pill route-pill ${cls}" href="#route" title="${t('Ghost Route')}"><span class="dot"></span>${MODE === 'strict' ? t('Nym · strict') : t('Nym')}</a>`;
  }

  return { appView, bind, leave, pill };
}
