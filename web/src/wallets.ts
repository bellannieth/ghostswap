// The wallet list shown by "Connect wallet". Binance Wallet always comes first.
import type { EIP1193Provider } from 'viem';

import { BSC_TESTNET_RPCS, IS_LOCAL, chain, walletProviders } from './chain';
import { lang, t } from './i18n';

export type WalletOption = {
  id: string;
  name: string;
  /** Icon from the wallet itself (EIP-6963), or a monogram when the wallet isn't installed. */
  icon?: string;
  mono?: { letter: string; bg: string; fg: string };
  note: string;
  recommended?: boolean;
  /** Connect in this page. */
  provider?: () => Promise<EIP1193Provider>;
  /** Or leave the page: open the site inside a wallet app, or an install page. */
  href?: string;
};

type Injected = EIP1193Provider & { isBinance?: boolean; isMetaMask?: boolean };
type W = { ethereum?: Injected; binancew3w?: { ethereum?: Injected; isExtension?: boolean } };

export const isMobile = () =>
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const isBinanceRdns = (rdns: string, name: string) => /binance/i.test(rdns) || /binance/i.test(name);

/** Wallet apps open a URL in their own browser through these links (each wallet's documented format). */
function openIn(wallet: 'metamask' | 'okx' | 'trust', url: string): string {
  if (wallet === 'metamask') return `https://metamask.app.link/dapp/${url.replace(/^https?:\/\//, '')}`;
  if (wallet === 'okx')
    return `https://www.okx.com/download?deeplink=${encodeURIComponent(`okx://wallet/dapp/url?dappUrl=${encodeURIComponent(url)}`)}`;
  return `https://link.trustwallet.com/open_url?coin_id=20000714&url=${encodeURIComponent(url)}`;
}

const OTHERS = [
  {
    id: 'metamask',
    name: 'MetaMask',
    rdns: 'io.metamask',
    install: 'https://metamask.io/download/',
    mono: { letter: 'M', bg: '#f6851b', fg: '#fff' },
  },
  {
    id: 'okx',
    name: 'OKX Wallet',
    rdns: 'com.okex.wallet',
    install: 'https://www.okx.com/web3',
    mono: { letter: 'O', bg: '#000', fg: '#fff' },
  },
  {
    id: 'trust',
    name: 'Trust Wallet',
    rdns: 'com.trustwallet.app',
    install: 'https://trustwallet.com/download',
    mono: { letter: 'T', bg: '#0500ff', fg: '#fff' },
  },
] as const;

/** The Binance Wallet logo, served from this site. */
export const BINANCE_ICON = '/wallets/binance.png';

let binanceQr: EIP1193Provider | undefined;

/** Binance's official connector: shows a QR code for the Binance app (or a deep link on phones). */
async function binanceQrProvider(): Promise<EIP1193Provider> {
  if (binanceQr) return binanceQr;
  // The connector uses Node's Buffer, which browsers don't have.
  const g = globalThis as unknown as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = (await import('buffer')).Buffer;
  const { getProvider } = await import('@binance/w3w-ethereum-provider');
  const p = getProvider({
    chainId: chain.id,
    rpc: { [chain.id]: BSC_TESTNET_RPCS[0] },
    showQrCodeModal: true,
    // The Binance modal knows these; others fall back to English.
    lng: ({ zh: 'zh-CN', 'zh-TW': 'zh-TW', es: 'es-ES', vi: 'vi-VN' } as Record<string, string>)[lang] ?? 'en',
  });
  binanceQr = p as unknown as EIP1193Provider;
  return binanceQr;
}

/** A Binance QR session from an earlier visit, if the connector kept one. */
export async function restoreBinanceQr(): Promise<EIP1193Provider | undefined> {
  const p = (await binanceQrProvider()) as unknown as { connected?: boolean };
  return p.connected ? binanceQr : undefined;
}

export function walletOptions(): WalletOption[] {
  const w = window as unknown as W;
  const here = location.href;
  const mobile = isMobile();
  const detected = walletProviders();
  const out: WalletOption[] = [];

  // 1. Binance Wallet: inside the Binance app, the browser extension, the QR code, or a deep link.
  const bin6963 = detected.find((d) => isBinanceRdns(d.info.rdns, d.info.name));
  const binInjected = w.ethereum?.isBinance
    ? w.ethereum
    : w.binancew3w?.isExtension
      ? w.binancew3w.ethereum
      : undefined;
  const binance: WalletOption = {
    id: 'binance',
    name: 'Binance Wallet',
    icon: BINANCE_ICON,
    mono: { letter: 'B', bg: '#f0b90b', fg: '#181a20' },
    recommended: true,
    note: '',
  };
  if (bin6963 || binInjected) {
    const prov = (bin6963?.provider ?? binInjected) as EIP1193Provider;
    out.push({ ...binance, note: t('Detected'), provider: () => Promise.resolve(prov) });
  } else if (IS_LOCAL) {
    // The Binance app can't reach a local node.
  } else if (mobile) {
    out.push({ ...binance, note: t('Opens this page in the Binance app'), href: binanceDeepLink(here) });
  } else {
    out.push({
      ...binance,
      id: 'binance-qr',
      note: t('Scan a QR code with the Binance app'),
      provider: binanceQrProvider,
    });
  }

  // 2. Every other wallet the browser announced (EIP-6963), with its own name and icon.
  for (const d of detected) {
    if (d === bin6963) continue;
    out.push({
      id: d.info.rdns || d.info.uuid,
      name: d.info.name,
      icon: d.info.icon,
      note: t('Detected'),
      provider: () => Promise.resolve(d.provider),
    });
  }

  // 3. An older wallet that only sets window.ethereum.
  if (!detected.length && w.ethereum && !w.ethereum.isBinance) {
    const eth = w.ethereum;
    out.push({
      id: 'injected',
      name: eth.isMetaMask ? 'MetaMask' : t('Browser wallet'),
      mono: { letter: '◆', bg: '#141414', fg: '#fff' },
      note: t('Detected'),
      provider: () => Promise.resolve(eth),
    });
  }

  // 4. Popular wallets that aren't here: open the site inside them (phone) or install them (computer).
  if (!IS_LOCAL)
    for (const o of OTHERS) {
      if (detected.some((d) => d.info.rdns === o.rdns)) continue;
      if (o.id === 'metamask' && w.ethereum?.isMetaMask && !detected.length) continue;
      out.push({
        id: o.id,
        name: o.name,
        mono: o.mono,
        note: mobile ? t('Opens this page in the app') : t('Not installed: get it ↗'),
        href: mobile ? openIn(o.id, here) : o.install,
      });
    }
  return out;
}

/** Binance's own link format for opening a page in the Binance app's wallet browser (from @binance/w3w-utils). */
function binanceDeepLink(url: string): string {
  const bnc = `bnc://app.binance.com/mp/app?appId=yFK5FCqYprrXDiVFbhyRx7&startPagePath=${btoa('/pages/browser/index')}&startPageQuery=${btoa(`url=${url}&defaultChainId=${chain.id}`)}`;
  return `https://app.binance.com/en/download?_dp=${btoa(bnc)}`;
}
