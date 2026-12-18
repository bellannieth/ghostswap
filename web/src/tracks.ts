// The BNB Chain Privacy Hackathon tracks Ghost Agent enters: only those that run on testnet with test assets,
// so nobody needs real funds. (Hinkal requires BNB mainnet; NEAR Intents, ZEC and AnomaPay move real assets.)
// Only modules marked `live` work today. The rest are labelled "Building" in the UI, never simulated.

/** Marks English text for translation (checked by scripts/check-i18n.mjs); translated at render time with t(). */
const tx = (s: string) => s;

export type TrackId = 'zama' | 'nym' | 'flap' | 'fourmeme' | 'privacypools';

export type Track = {
  id: TrackId;
  partner: string;
  track: string;
  module: string;
  prize: string;
  prizeNote: string;
  live: boolean;
  /** What the module does, in one sentence. */
  pitch: string;
  /** What the track asks for. */
  ask: string;
  /** How the module meets it. */
  plan: string[];
  /** Line icon (SVG path data, 24×24, stroked). */
  icon: string;
};

export const TRACKS: Track[] = [
  {
    id: 'zama',
    partner: 'Zama',
    track: tx('Confidential onchain finance'),
    module: 'Ghost Swap',
    prize: '$10,000',
    prizeNote: tx('Paid in cUSDT, split across up to five winners.'),
    live: true,
    pitch: tx('Encrypted swaps in sealed batches, plus stop-loss orders nobody can see.'),
    ask: tx('A confidential finance app on BSC Testnet that computes on encrypted data with FHE.'),
    plan: [],
    icon: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  },
  {
    id: 'nym',
    partner: 'Nym',
    track: tx('Network privacy for wallets, apps and agents'),
    module: 'Ghost Route',
    prize: '$10,000',
    prizeNote: tx('Allocation to be announced.'),
    live: false,
    pitch: tx('Every request the app makes to BNB Chain goes through the Nym mixnet, with a live routing report.'),
    ask: tx('Route a BNB Chain app’s traffic through the Nym mixnet and prove it with a routing report.'),
    plan: [
      tx('Send RPC and relayer traffic through Nym mix-fetch, with a switch that blocks any clearnet bypass.'),
      tx('Publish the report: every flow listed, source IP with and without the mixnet, and latency for three flows.'),
    ],
    icon: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6H15a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h6.5"/>',
  },
  {
    id: 'flap',
    partner: 'Flap',
    track: tx('Privacy-powered token launches'),
    module: 'Ghost Raise',
    prize: '$5,000',
    prizeNote: tx('Allocation to be announced.'),
    live: false,
    pitch: tx('Private fundraising on Flap Pool Launch: contributions stay hidden until the raise closes.'),
    ask: tx('Combine Flap Pool Launch with privacy technology in a working prototype.'),
    plan: [
      tx('Contributors commit encrypted amounts; only the total is revealed at the close.'),
      tx('The launch then runs through Flap Pool Launch on BNB Testnet with the final allocation.'),
    ],
    icon: '<ellipse cx="9" cy="7" rx="6" ry="3"/><path d="M3 7v5c0 1.7 2.7 3 6 3s6-1.3 6-3V7"/><path d="M9 15v2c0 1.7 2.7 3 6 3s6-1.3 6-3v-5c0-1.7-2.7-3-6-3"/>',
  },
  {
    id: 'fourmeme',
    partner: 'Four.meme',
    track: tx('Private moves, public memes'),
    module: 'Ghost Launch',
    prize: '$5,000',
    prizeNote: tx('First place $3,000, second place $2,000.'),
    live: false,
    pitch: tx('Fair meme launches with sealed, encrypted bids, and trading that hides your intent.'),
    ask: tx('A privacy-powered way to launch, trade or own memecoins on BNB Chain, with verifiable rules.'),
    plan: [
      tx('Sealed bids encrypted with Zama FHE; allocation follows public, auditable rules.'),
      tx('After launch, trade it through Ghost Swap’s sealed batches so nobody sees your size.'),
    ],
    icon: '<path d="M9 15l-3-3 2-4c3-5 8-6 13-6 0 5-1 10-6 13l-4 2z"/><path d="M6 15c-1.5 1.5-2 4-2 5 1 0 3.5-.5 5-2"/><circle cx="15" cy="9" r="1.5"/>',
  },
  {
    id: 'privacypools',
    partner: 'Privacy Pools',
    track: tx('Private payments, swaps and yield'),
    module: 'Ghost Pay',
    prize: '$2,500',
    prizeNote: tx('Prize pool for the track.'),
    live: false,
    pitch: tx('Private payments on BNB Chain: deposit once, then pay without linking the two.'),
    ask: tx('Use the Privacy Pools v2 SDK for a core operation on BNB Chain.'),
    plan: [
      tx('Deposit and private withdrawal to any address with the Privacy Pools v2 SDK.'),
      tx('A simple pay screen for merchants and agents, with what stays private spelled out.'),
    ],
    icon: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  },
];

export const trackById = (id: string) => TRACKS.find((t) => t.id === id);
