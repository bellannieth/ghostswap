// Ghost Agent's modules. Each runs on BSC Testnet with test assets, so nobody needs real funds.
// Only modules marked `live` work today. The rest are labelled "Building" in the UI, never simulated.

/** Marks English text for translation (checked by scripts/check-i18n.mjs); translated at render time with t(). */
const tx = (s: string) => s;

export type TrackId = 'swap' | 'route' | 'raise' | 'launch' | 'pay';

export type Track = {
  id: TrackId;
  /** The privacy technology the module is built with. */
  partner: string;
  module: string;
  live: boolean;
  /** Runs on BNB Chain mainnet with real tokens (the others run on BSC Testnet). */
  mainnet?: boolean;
  /** What the module does, in one sentence. */
  pitch: string;
  /** How the module works (shown while it is being built). */
  plan: string[];
  /** Line icon (SVG path data, 24×24, stroked). */
  icon: string;
};

export const TRACKS: Track[] = [
  {
    id: 'swap',
    partner: 'Zama',
    module: 'Ghost Swap',
    live: true,
    pitch: tx('Encrypted swaps in sealed batches, plus stop-loss orders nobody can see.'),
    plan: [],
    icon: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  },
  {
    id: 'route',
    partner: 'Nym',
    module: 'Ghost Route',
    live: false,
    pitch: tx('Every request the app makes to BNB Chain goes through the Nym mixnet, with a live routing report.'),
    plan: [
      tx('Send RPC and relayer traffic through Nym mix-fetch, with a switch that blocks any clearnet bypass.'),
      tx('Publish the report: every flow listed, source IP with and without the mixnet, and latency for three flows.'),
    ],
    icon: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6H15a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h6.5"/>',
  },
  {
    id: 'raise',
    partner: 'Flap',
    module: 'Ghost Raise',
    live: false,
    pitch: tx('Private fundraising on Flap Pool Launch: contributions stay hidden until the raise closes.'),
    plan: [
      tx('Contributors commit encrypted amounts; only the total is revealed at the close.'),
      tx('The launch then runs through Flap Pool Launch on BNB Testnet with the final allocation.'),
    ],
    icon: '<ellipse cx="9" cy="7" rx="6" ry="3"/><path d="M3 7v5c0 1.7 2.7 3 6 3s6-1.3 6-3V7"/><path d="M9 15v2c0 1.7 2.7 3 6 3s6-1.3 6-3v-5c0-1.7-2.7-3-6-3"/>',
  },
  {
    id: 'launch',
    partner: 'Zama',
    module: 'Ghost Launch',
    live: true,
    pitch: tx('Fair meme launches with sealed, encrypted bids: one price for everyone, no sniping, no whale-watching.'),
    plan: [
      tx('Sealed bids encrypted with Zama FHE; allocation follows public, auditable rules.'),
      tx('After launch, trade it through Ghost Swap’s sealed batches so nobody sees your size.'),
    ],
    icon: '<path d="M9 15l-3-3 2-4c3-5 8-6 13-6 0 5-1 10-6 13l-4 2z"/><path d="M6 15c-1.5 1.5-2 4-2 5 1 0 3.5-.5 5-2"/><circle cx="15" cy="9" r="1.5"/>',
  },
  {
    id: 'pay',
    partner: 'AnomaPay',
    module: 'Ghost Pay',
    live: true,
    mainnet: true,
    pitch: tx(
      'Private payments on BNB Chain: shield stablecoins once, then pay anyone without showing amounts or who paid whom.',
    ),
    plan: [
      tx('Shield, send privately and withdraw on BNB Chain with the AnomaPay SDK.'),
      tx('Payment links and one-click payouts to many people, with what stays private spelled out.'),
    ],
    icon: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  },
];

export const trackById = (id: string) => TRACKS.find((t) => t.id === id);
