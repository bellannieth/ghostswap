// Decryption permits: one wallet signature lets the user read their own encrypted values for 7 days.
// Shared by the Ghost Launch and Ghost Raise pages. Permits are cached in memory and in localStorage.
import type { Address, Hex, WalletClient } from 'viem';

import { CHAIN_ID, type Deployment, getFhevm } from './chain';
import { t } from './i18n';

export type Permit = { keyPair: unknown; permit: unknown; expires: number };

type PermitCtx = {
  /** localStorage key prefix; keep it stable so stored permits stay valid. */
  prefix: string;
  dep(): Deployment | undefined;
  account(): Address | undefined;
  wallet(): WalletClient | undefined;
  toast(html: string): void;
};

export function createPermits(ctx: PermitCtx) {
  const permits = new Map<string, Permit>();

  return async function permitFor(contracts: Address[]): Promise<Permit> {
    const me = ctx.account()!.toLowerCase();
    const list = [...new Set(contracts.map((c) => c.toLowerCase()))].sort();
    const key = `${ctx.prefix}:${CHAIN_ID}:${me}:${list.join(',')}`;
    const fhe = await getFhevm(ctx.dep()!);
    const cached = permits.get(key);
    if (cached && cached.expires * 1000 > Date.now()) return cached;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const p = JSON.parse(raw) as Permit;
        if (p.expires * 1000 > Date.now()) {
          const keyPair = await fhe.parseTransportKeyPair(p.keyPair as never);
          const parsed = {
            keyPair,
            permit: await fhe.parseSignedDecryptionPermit({
              serializedPermit: p.permit,
              transportKeyPair: keyPair,
            } as never),
            expires: p.expires,
          };
          permits.set(key, parsed);
          return parsed;
        }
      }
    } catch {
      /* fall through and sign a new one */
    }
    const keyPair = await fhe.generateTransportKeyPair();
    const start = Math.floor(Date.now() / 1000) - 60;
    const duration = 7 * 86400;
    ctx.toast(
      t('Sign the message in your wallet. It is free and lets only you read your encrypted values for 7 days.'),
    );
    const signed = await fhe.signDecryptionPermit({
      contractAddresses: list as Hex[],
      startTimestamp: start,
      durationSeconds: duration,
      signerAddress: ctx.account()!,
      signer: ctx.wallet()!,
      transportKeyPair: keyPair,
    });
    const p = { keyPair, permit: signed, expires: start + duration };
    permits.set(key, p);
    try {
      const store = {
        keyPair: await fhe.serializeTransportKeyPair({ transportKeyPair: keyPair }),
        permit: await fhe.serializeSignedDecryptionPermit({ signedPermit: signed }),
        expires: p.expires,
      };
      localStorage.setItem(
        key,
        JSON.stringify(store, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      );
    } catch {
      /* storage is a convenience only */
    }
    return p;
  };
}
