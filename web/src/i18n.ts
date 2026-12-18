// English is the source text and the lookup key. Chinese (Simplified) is a full translation.
// `npm run i18n:check` fails if any t('…') string in the app has no Chinese entry.

export type Lang = 'en' | 'zh';

const STORE = 'ghostswap:lang';

function detect(): Lang {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    /* storage unavailable */
  }
  return /^zh/i.test(navigator.language) ? 'zh' : 'en';
}

export let lang: Lang = detect();

export function setLang(l: Lang) {
  lang = l;
  document.documentElement.lang = l === 'zh' ? 'zh-CN' : 'en';
  try {
    localStorage.setItem(STORE, l);
  } catch {
    /* storage unavailable */
  }
}
setLang(lang);

type Vars = Record<string, string | number | bigint>;

/** Translates `s` and fills `{name}` placeholders from `vars`. */
export function t(s: string, vars?: Vars): string {
  let out = lang === 'zh' ? (ZH[s] ?? s) : s;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  return out;
}

export const ZH: Record<string, string> = {
  // faucets
  '<b>Option 1</b> · BNB Chain faucet ↗': '<b>方式 1</b> · BNB Chain 官方水龙头 ↗',
  'Official. Needs a small BNB balance on mainnet.': '官方渠道。需要主网持有少量 BNB。',
  '<b>Option 2</b> · @faucet_trade_bot on Telegram ↗': '<b>方式 2</b> · Telegram 机器人 @faucet_trade_bot ↗',
  'No requirements. Third-party: only ever give it your address.':
    '无任何要求。第三方服务：只提供你的钱包地址，切勿提供其他信息。',

  // errors
  'You rejected the request in your wallet.': '你在钱包中拒绝了该请求。',
  'Not enough tBNB for gas. Get free tBNB from a faucet.': 'tBNB 不足，无法支付 Gas。请先从水龙头领取免费 tBNB。',
  "This batch can't close yet. It needs {n} orders and at least {s} seconds open.":
    '该批次暂时无法关闭：需要至少 {n} 笔订单，且已开放至少 {s} 秒。',
  'Faucet already used. Try again after {time}.': '水龙头已领取过，请在 {time} 之后再试。',
  'Ghost order slots are full (2 per address, 10 in total). Cancel one first.':
    '幽灵订单名额已满（每个地址 2 个，总共 10 个）。请先取消一个。',
  'Enable trading first, so the pool can take your sealed order.': '请先开启交易，资金池才能接收你的密封订单。',
  'That batch is not in the right state for this action. Refreshing.': '该批次当前状态不支持此操作，正在刷新。',
  'Already done.': '已完成。',
  'This batch is full. Wait for it to close.': '该批次已满，请等待其关闭。',
  'Ghost Swap is not deployed on chain {id} yet.': 'Ghost Swap 尚未部署在链 {id} 上。',
  'The wallet did not share an account.': '钱包未提供账户。',
  'Your wallet could not switch to BNB Smart Chain Testnet. Switch the network to BSC Testnet (chain ID 97) in your wallet, then connect again.':
    '你的钱包无法切换到 BNB Smart Chain 测试网。请在钱包中手动切换到 BSC 测试网（链 ID 97），然后重新连接。',

  // encryption progress
  'your order': '你的订单',
  'amount, trigger price and direction': '数量、触发价格和方向',
  '<b>Encrypting {what} in this browser…</b>': '<b>正在本浏览器中加密{what}…</b>',
  'Building a zero-knowledge proof takes about 20 seconds the first time, while the encryption key downloads. Keep this tab open.':
    '生成零知识证明首次约需 20 秒（需下载加密密钥），请保持此页面打开。',
  'Building a zero-knowledge proof takes about 15 seconds. Keep this tab open.':
    '生成零知识证明约需 15 秒，请保持此页面打开。',

  // no wallet
  'No wallet found in this browser.': '此浏览器中未检测到钱包。',
  'On a phone, copy this link and open it in the browser inside Binance Wallet, MetaMask or OKX Wallet. On a computer, install a wallet extension.':
    '手机用户：复制此链接，在币安钱包、MetaMask 或 OKX 钱包的内置浏览器中打开。电脑用户：请安装钱包浏览器插件。',
  'Copy link': '复制链接',
  'Link copied. Paste it into your wallet app’s browser.': '链接已复制，请粘贴到钱包应用的内置浏览器中。',

  // transactions
  'Confirm in your wallet…': '请在钱包中确认…',
  'Waiting for the block…': '等待区块确认…',
  view: '查看',
  '{label} failed on-chain.': '{label}：链上执行失败。',
  'Claim 10 gBNB': '领取 10 gBNB',
  'Claim 6,000 gUSD': '领取 6,000 gUSD',
  'Allow the pool to move your {sym} (30 days)': '授权资金池转移你的 {sym}（30 天）',
  'Enter an amount.': '请输入数量。',
  'Encryption failed: {e}': '加密失败：{e}',
  'Place sealed order': '提交密封订单',
  'Order sealed. Only you can see what it is. It settles when the batch closes.':
    '订单已密封，只有你能看到内容。批次关闭时结算。',
  'Enter a trigger price.': '请输入触发价格。',
  'Place ghost order': '提交幽灵订单',
  'Ghost order placed. Its trigger price is encrypted. It is checked at every batch close.':
    '幽灵订单已提交。触发价格已加密，每次批次关闭时都会检查。',
  'Decrypting batch #{id} totals through the Zama network…': '正在通过 Zama 网络解密批次 #{id} 的总量…',
  "Couldn't get the decryption yet: {e}. Press Settle again in a moment.":
    '暂时无法获取解密结果：{e}。请稍后再点「结算」。',
  'Settle batch #{id}': '结算批次 #{id}',
  'Close batch #{id}': '关闭批次 #{id}',
  'Claim {n} payouts': '领取 {n} 笔收益',
  'Claim payout': '领取收益',
  'Cancel order': '取消订单',
  'Cancel ghost order': '取消幽灵订单',
  'Sign the message in your wallet. It is free and lets only you read your encrypted values for 7 days.':
    '请在钱包中签名。签名免费，让你在 7 天内查看自己的加密数据，其他人无法查看。',
  "Couldn't decrypt: {e}": '解密失败：{e}',

  // orders
  'Not triggered (0)': '未触发 (0)',
  '0 (balance too low)': '0（余额不足）',
  'Sell {amt} {sym}': '卖出 {amt} {sym}',
  Cancelled: '已取消',
  Claimed: '已领取',
  'Sealed · waiting': '已密封 · 等待中',
  Settling: '结算中',
  'Ready to claim': '可领取',
  Open: '开放',
  Closing: '关闭中',
  Settled: '已结算',

  // header + hero
  'Not available': '暂不可用',
  'Connect wallet': '连接钱包',
  'Local node': '本地节点',
  'BSC Testnet': 'BSC 测试网',
  'Switch language': '切换语言',

  // trade card
  Trade: '交易',
  'Step 1: get free tBNB for gas': '第 1 步：领取免费 tBNB 作为 Gas',
  'Every action costs a tiny amount of test BNB (no real value). Copy your address, paste it into either faucet, then come back. This page updates by itself.':
    '每个操作都需要极少量测试 BNB（无实际价值）。复制你的地址，粘贴到任一水龙头，然后回到这里。页面会自动更新。',
  Copy: '复制',
  'Step 2: get free 10 gBNB + 6,000 gUSD': '第 2 步：免费领取 10 gBNB + 6,000 gUSD',
  'Test tokens from this site’s faucet. You can claim again every hour.':
    '本站水龙头发放的测试代币，每小时可领取一次。',
  'Step 3: enable trading': '第 3 步：开启交易',
  'One-time: lets the pool take the amount you encrypt. It can never see that amount.':
    '只需一次：允许资金池扣取你加密的数量，资金池永远看不到这个数量。',
  'Encrypt &amp; place ghost order': '加密并提交幽灵订单',
  'Encrypt &amp; place order': '加密并提交订单',
  'Trigger price (gUSD per gBNB)': '触发价格（gUSD / gBNB）',
  'spot {p}': '现价 {p}',
  'Fire when price ≤ trigger': '价格 ≤ 触发价时执行',
  'Fire when price ≥ trigger': '价格 ≥ 触发价时执行',
  'Expires after': '有效期',
  '1 day': '1 天',
  '{d} days': '{d} 天',
  '<b>Your trigger price and direction are encrypted.</b> At every batch close, the contract compares them with the price without decrypting them. Slots: {used}/{max}.':
    '<b>你的触发价格和方向均已加密。</b>每次批次关闭时，合约在不解密的情况下将其与价格比较。名额：{used}/{max}。',
  'Final price is set when the batch settles. Opposite orders match at spot with no fee. Only the leftover trades against the pool (0.3% fee).':
    '最终价格在批次结算时确定。反向订单按现价撮合，零手续费；只有剩余部分与资金池交易（0.3% 手续费）。',
  'Sealed swap': '密封兑换',
  'Ghost order': '幽灵订单',
  'If triggered, sell': '触发后卖出',
  'You sell': '你卖出',
  'balance {b}': '余额 {b}',
  'Switch direction': '切换方向',
  'You receive': '你收到',
  'at trigger': '按触发价',
  'at batch price': '按批次价格',

  // wallet card
  'Get started': '开始使用',
  '<b>Connect a wallet</b> (MetaMask, Binance Wallet, OKX…). It switches to BSC Testnet for you.':
    '<b>连接钱包</b>（MetaMask、币安钱包、OKX…），会自动切换到 BSC 测试网。',
  'BNB Chain faucet': 'BNB Chain 官方水龙头',
  '<b>Get free test tokens</b>: tBNB for gas from the {faucet} (needs a small mainnet BNB balance) or {bot} on Telegram (no requirements), then gBNB and gUSD with one click here.':
    '<b>领取免费测试代币</b>：从 {faucet}（需主网持有少量 BNB）或 Telegram 上的 {bot}（无要求）领取 tBNB 作为 Gas，然后在本站一键领取 gBNB 和 gUSD。',
  '<b>Place a sealed order.</b> Watch the public ledger: everyone sees a black bar. You see your trade.':
    '<b>提交密封订单。</b>查看公开账本：别人只看到黑条，只有你能看到自己的交易。',
  'Your encrypted balances': '你的加密余额',
  'Refresh private view': '刷新私密视图',
  'Reveal (only to you)': '解密查看（仅自己可见）',
  'On-chain, these are ciphertexts. Revealing asks your wallet for a free signature and decrypts in your browser.':
    '链上存储的是密文。解密需要钱包免费签名一次，并在你的浏览器中完成。',
  'Get 10 gBNB + 6,000 gUSD': '领取 10 gBNB + 6,000 gUSD',
  'tBNB faucet ↗': 'tBNB 水龙头 ↗',
  'tBNB on Telegram ↗': 'Telegram 领 tBNB ↗',
  'You have {n} tBNB. Get a little from the faucet to pay gas.': '你有 {n} tBNB，请从水龙头领取一些用于支付 Gas。',

  // batch card
  'Current batch': '当前批次',
  'Loading…': '加载中…',
  'Ready to close': '可以关闭',
  'Needs 1 more order': '还需 1 笔订单',
  'Needs {n} more orders': '还需 {n} 笔订单',
  'Closes in {t}': '{t} 后关闭',
  'Batch #{id} is sealed': '批次 #{id} 已密封',
  'Its totals are being decrypted. Anyone can submit the result.': '正在解密总量，任何人都可以提交结果。',
  Settle: '结算',
  '1 sealed order': '1 笔密封订单',
  '{n} sealed orders': '{n} 笔密封订单',
  '1 ghost order watching': '1 个幽灵订单监控中',
  '{n} ghost orders watching': '{n} 个幽灵订单监控中',
  'Spot price': '现价',
  'Pool gBNB': '资金池 gBNB',
  'Pool gUSD': '资金池 gUSD',
  'Close &amp; settle batch #{id}': '关闭并结算批次 #{id}',
  'Anyone can close a batch once it has {n} orders and {s}s have passed. Only the two batch totals are ever decrypted.':
    '批次满 {n} 笔订单且已过 {s} 秒后，任何人都可以关闭它。只有两个批次总量会被解密。',

  // ledger
  '(you)': '（你）',
  'ghost check': '幽灵检查',
  order: '订单',
  'Batch #{id} · public result': '批次 #{id} · 公开结果',
  'gBNB sold in': '卖出的 gBNB 总量',
  'gUSD sold in': '卖出的 gUSD 总量',
  'Price after': '结算后价格',
  'Still secret': '仍然保密',
  'Who sold what': '谁卖了什么',
  "Each order's size": '每笔订单的数量',
  'Ghost trigger prices': '幽灵订单触发价',
  'What the chain sees': '链上能看到什么',
  'latest orders': '最新订单',
  Order: '订单',
  Trader: '交易者',
  Type: '类型',
  'gBNB in': 'gBNB 输入',
  'gUSD in': 'gUSD 输入',
  Batch: '批次',
  'No orders yet. Be the first: everyone will see a black bar.': '还没有订单。来做第一个吧：所有人只会看到一条黑条。',

  // your orders
  'No fill': '未成交',
  Cancel: '取消',
  Claim: '领取',
  'Order #{id} · batch #{b}': '订单 #{id} · 批次 #{b}',
  ' · from ghost #{g}': ' · 来自幽灵订单 #{g}',
  'fired (nothing left)': '已执行（无剩余）',
  '{amt} waiting': '{amt} 待执行',
  expired: '已过期',
  'expires {date}': '到期 {date}',
  'Ghost #{id}: fire when price {dir} {trig}': '幽灵订单 #{id}：价格 {dir} {trig} 时执行',
  Withdraw: '取回',
  'Claim all ({n})': '全部领取（{n}）',
  'Your orders': '你的订单',
  'No orders yet.': '还没有订单。',
  'Payouts arrive as encrypted balances. Press <b>Reveal</b> to see amounts; nobody else can.':
    '收益以加密余额形式到账。点击<b>解密查看</b>即可看到数量，其他人无法看到。',

  // how it works
  'How it stays private': '如何保护隐私',
  "<b>Encrypted in your browser.</b> You submit two encrypted amounts, one per token, with one of them zero. The chain can't tell which way you trade.":
    '<b>在浏览器中加密。</b>你提交两个加密数量，每种代币一个，其中一个为零。链上无法判断你的交易方向。',
  "<b>Sealed batch.</b> Orders add up under encryption. There is no order-by-order execution, so there's nothing to front-run or sandwich.":
    '<b>密封批次。</b>订单在加密状态下累加，不逐笔执行，因此无法被抢跑或夹击。',
  '<b>Only totals are decrypted.</b> When the batch closes, the Zama network decrypts the two totals with a signed proof. Opposite flow matches at spot; only the net leftover trades against the pool.':
    '<b>只解密总量。</b>批次关闭时，Zama 网络解密两个总量并附带签名证明。反向订单按现价撮合，只有净剩余部分与资金池交易。',
  "<b>Private payouts.</b> Each trader's share is computed under encryption and sent as an encrypted balance.":
    '<b>私密到账。</b>每位交易者的份额在加密状态下计算，并以加密余额形式发放。',
  "<b>Limit, stated plainly:</b> batch totals are public. If every other order in a batch is yours, you can work out the rest. That's why a batch needs {n} orders, and why more traders means more privacy.":
    '<b>坦白说明局限：</b>批次总量是公开的。如果一个批次中其他订单都是你的，你就能推算出剩下那笔。因此每个批次至少需要 {n} 笔订单，交易者越多，隐私越强。',

  // wallet picker
  'Connect a wallet': '连接钱包',
  Close: '关闭',
  Recommended: '推荐',
  Detected: '已检测到',
  'Opens this page in the Binance app': '在币安 App 中打开本页面',
  'Scan a QR code with the Binance app': '用币安 App 扫码连接',
  'Browser wallet': '浏览器钱包',
  'Opens this page in the app': '在钱包 App 中打开本页面',
  'Not installed: get it ↗': '未安装：前往下载 ↗',
  'Connecting to Binance… a QR code will appear.': '正在连接币安… 二维码即将出现。',
  "Couldn't reach Binance's connection service. Try again, or open this page in the Binance app.":
    '无法连接币安的连接服务。请重试，或在币安 App 中打开本页面。',
  'Ghost Agent never asks for your seed phrase or private key.': 'Ghost Agent 绝不会索要你的助记词或私钥。',

  'Copy address': '复制地址',
  Disconnect: '断开连接',
  'Address copied.': '地址已复制。',

  // tracks (sidebar + module pages)
  Live: '已上线',
  Building: '开发中',
  'Live on BSC Testnet': '已在 BSC 测试网上线',
  'Not live yet. When this module ships, it will run here as a real flow, not a simulation.':
    '尚未上线。该模块发布后将在此运行真实流程，而非模拟。',
  'Try Ghost Swap, which is live': '体验已上线的 Ghost Swap',
  'Encrypted swaps in sealed batches, plus stop-loss orders nobody can see.':
    '在密封批次中进行加密兑换，外加无人能看到的止损订单。',
  'Every request the app makes to BNB Chain goes through the Nym mixnet, with a live routing report.':
    '应用发往 BNB Chain 的每个请求都经过 Nym 混合网络，并提供实时路由报告。',
  'Send RPC and relayer traffic through Nym mix-fetch, with a switch that blocks any clearnet bypass.':
    '通过 Nym mix-fetch 发送 RPC 和中继流量，并有开关阻止任何明网绕行。',
  'Publish the report: every flow listed, source IP with and without the mixnet, and latency for three flows.':
    '发布报告：列出每个流量，对比使用与不使用混合网络时的来源 IP，以及三个流量的延迟。',
  'Private fundraising on Flap Pool Launch: contributions stay hidden until the raise closes.':
    '基于 Flap Pool Launch 的私密募资：募资结束前，所有出资保持隐藏。',
  'Contributors commit encrypted amounts; only the total is revealed at the close.':
    '出资者提交加密金额，结束时只公开总额。',
  'Fair meme launches with sealed, encrypted bids: one price for everyone, no sniping, no whale-watching.':
    '公平的 meme 发行，出价全程密封加密：人人同价，没有狙击，没有盯巨鲸。',
  'Sealed bids encrypted with Zama FHE; allocation follows public, auditable rules.':
    '出价由 Zama FHE 加密密封，分配遵循公开、可审计的规则。',
  'After launch, trade it through Ghost Swap’s sealed batches so nobody sees your size.':
    '发行后通过 Ghost Swap 的密封批次交易，没人能看到你的仓位大小。',
  'Private payments on BNB Chain: deposit once, then pay without linking the two.':
    'BNB Chain 上的私密支付：存入一次，付款时无法与存款关联。',
  'Deposit and private withdrawal to any address with the Privacy Pools v2 SDK.':
    '使用 Privacy Pools v2 SDK 存款，并私密提取到任意地址。',
  'A simple pay screen for merchants and agents, with what stays private spelled out.':
    '为商家和智能体提供简洁的支付界面，并写明哪些信息保持私密。',

  // Ghost Agent layout
  'Source code': '源代码',
  'Pool on BscScan': '在 BscScan 查看资金池',
  Links: '链接',
  Menu: '菜单',
  'Place a sealed order': '提交密封订单',
  App: '应用',
  'Privacy design': '隐私设计',
  'Your balances': '你的余额',
  'Only you, after signing a free permit': '只有你，签署一次免费授权后可见',
  'Your order amounts and direction': '你的订单数量和方向',
  'Only you. The pool computes on them without seeing them.': '只有你。资金池在看不到的情况下对其计算。',
  'Your ghost trigger price and direction': '你的幽灵订单触发价和方向',
  'Only you': '只有你',
  'Your payout': '你的收益',
  'Only you. It is computed under encryption.': '只有你。它在加密状态下计算。',
  'A batch’s two totals': '批次的两个总量',
  'Everyone, once the batch has closed, with a KMS-signed proof': '所有人，在批次关闭后，附带 KMS 签名证明',
  'Price after settlement': '结算后价格',
  Everyone: '所有人',
  'Who traded, and when': '谁交易、何时交易',
  'Everyone: each transaction’s sender is public': '所有人：每笔交易的发送者是公开的',
  'What stays encrypted, and who can decrypt it': '哪些数据保持加密，谁能解密',
  Value: '数据',
  'Who can see it': '谁能看到',
  'The launch then runs through Flap Pool Launch on BNB Testnet with the final allocation.':
    '随后按最终分配在 BNB 测试网上通过 Flap Pool Launch 完成发行。',

  // footer + misc
  'Pool {a}': '资金池 {a}',
  'Test tokens only. No real value.': '仅限测试代币，无实际价值。',
  Source: '源代码',
  'Address copied. Paste it into the faucet.': '地址已复制，请粘贴到水龙头。',
  'Copy this address: {a}': '请复制此地址：{a}',
  "Couldn't reach BSC Testnet: {e}. Retrying…": '无法连接 BSC 测试网：{e}。正在重试…',
  // Ghost Launch
  'Create a launch': '发起一次发行',
  'Launchpad {a}': '发行合约 {a}',
  'Give the token a name (up to 32 characters).': '请为代币命名（最多 32 个字符）。',
  'The symbol must be 1 to 10 letters or digits.': '代币符号须为 1 到 10 个字母或数字。',
  'Check the numbers: supply, soft cap and wallet cap must be above zero.':
    '请检查数值：发售数量、软顶和单钱包上限都必须大于零。',
  'Create launch {sym}': '发起 {sym} 发行',
  'Launch created. Share this page: bids are sealed until the launch ends.':
    '发行已创建。分享此页面：发行结束前所有出价都是密封的。',
  'Allow Ghost Launch to move your gUSD (30 days)': '允许 Ghost Launch 划转你的 gUSD（30 天）',
  'your bid': '你的出价',
  'Place sealed bid': '提交密封出价',
  'Bid sealed. Only you can see its size. Anything above the wallet cap comes straight back.':
    '出价已密封，只有你能看到金额。超出单钱包上限的部分会立即退回。',
  'Decrypting the total raised through the Zama network…': '正在通过 Zama 网络解密募集总额…',
  "Couldn't get the decryption yet: {e}. Press Finalize again in a moment.":
    '暂时无法获取解密结果：{e}。请稍后再次点击“完成结算”。',
  'Finalize launch': '完成发行结算',
  'Close launch': '结束发行',
  'Claim tokens': '领取代币',
  'Claim refund': '领取退款',
  'Tokens sent as an encrypted balance. Press Reveal to see how many.': '代币已以加密余额发送。点击“显示”查看数量。',
  'Refund sent to your encrypted gUSD balance.': '退款已发送到你的加密 gUSD 余额。',
  'Ends in {t}': '{t} 后结束',
  'Decrypting total': '正在解密总额',
  Launched: '已发行',
  Refunding: '退款中',
  'Step 2: get free 6,000 gUSD': '第 2 步：免费领取 6,000 gUSD',
  'Step 3: enable bidding': '第 3 步：开启出价',
  'One-time: lets Ghost Launch take the amount you encrypt. It can never see that amount.':
    '仅需一次：允许 Ghost Launch 划转你加密的金额。它永远看不到这个金额。',
  'Your sealed bid (gUSD)': '你的密封出价（gUSD）',
  'Encrypt &amp; place sealed bid': '加密并提交密封出价',
  'You can bid more than once; your total counts up to the {cap} gUSD wallet cap and anything above it is refunded at once. A bid can’t be withdrawn.':
    '你可以多次出价；总额最多按 {cap} gUSD 的单钱包上限计入，超出部分立即退回。出价不可撤回。',
  'Close &amp; finalize launch': '结束并完成发行结算',
  'Finalize with decryption proof': '用解密证明完成结算',
  'Anyone can do this after the deadline. Only the total raised is decrypted, with a proof the contract checks.':
    '截止后任何人都可以执行。只有募集总额会被解密，并附带合约校验的证明。',
  'Claim your tokens': '领取你的代币',
  'Claim your refund': '领取你的退款',
  'Claimed. Your tokens are in your wallet as an encrypted balance.': '已领取。你的代币以加密余额存放在钱包中。',
  'Refund claimed.': '退款已领取。',
  'This launch has ended. You did not bid in it.': '本次发行已结束，你没有参与出价。',
  'Ghost Launch': 'Ghost Launch',
  'Ghost Launch is not deployed on this network yet.': 'Ghost Launch 尚未部署到此网络。',
  Launch: '发行',
  'No launches yet': '暂无发行',
  'Start the first one with Create a launch. It takes one transaction.': '点击“发起一次发行”创建第一个，只需一笔交易。',
  'Total raised': '募集总额',
  'Price per token': '每枚代币价格',
  'Your bid': '你的出价',
  'Your {sym}': '你的 {sym}',
  'For sale': '发售数量',
  'Soft cap': '软顶',
  'Wallet cap': '单钱包上限',
  Bidders: '出价人数',
  'min {n}': '最少 {n}',
  '1 bidder': '1 位出价者',
  '{n} bidders': '{n} 位出价者',
  Launches: '发行列表',
  'newest first': '最新在前',
  'launch #{id}': '发行 #{id}',
  Bidder: '出价者',
  'Bid (gUSD)': '出价（gUSD）',
  Tokens: '代币',
  'No bids yet. Everyone will see that you bid, never how much.':
    '暂无出价。所有人都能看到你出了价，但永远看不到金额。',
  'Public: who bid, how many wallets, and the total once the launch ends. Encrypted: every bid and every allocation. Rule check: price = total ÷ tokens for sale, the same for everyone.':
    '公开：谁出了价、共有多少钱包，以及发行结束后的总额。加密：每笔出价和每份分配。规则核验：价格 = 总额 ÷ 发售数量，人人相同。',
  Token: '代币',
  Creator: '创建者',
  '{n} min': '{n} 分钟',
  '1 hour': '1 小时',
  'Create launch': '创建发行',
  'Token name': '代币名称',
  'up to 32': '最多 32',
  Symbol: '符号',
  'up to 10': '最多 10',
  'Tokens for sale': '发售数量',
  'Creator tokens': '创建者代币',
  public: '公开',
  'Soft cap (gUSD)': '软顶（gUSD）',
  'Wallet cap (gUSD)': '单钱包上限（gUSD）',
  'Bidding stays open for': '出价开放时长',
  'Creating costs only gas. The token is minted only if the launch succeeds: tokens for sale go to bidders, creator tokens to you, and the gUSD raised to you.':
    '创建只需支付 gas。只有发行成功才会铸造代币：发售部分归出价者，创建者代币和募集到的 gUSD 归你。',
  'Each bid amount': '每笔出价金额',
  'Only the bidder. The contract adds bids up without seeing them.': '仅出价者本人。合约在看不到金额的情况下累加出价。',
  'Whether a bid hit the wallet cap': '出价是否触及单钱包上限',
  'Only the bidder. The refund of any excess is always sent, even when it is zero.':
    '仅出价者本人。超额退款总会发送，即使金额为零。',
  'Each allocation of tokens': '每份代币分配',
  'Only the bidder. It is computed under encryption.': '仅出价者本人。分配在加密状态下计算。',
  'Token balances after launch': '发行后的代币余额',
  'Only the holder: the meme token is a confidential token': '仅持有者本人：该 meme 代币是机密代币',
  'Everyone, once the launch has closed, with a KMS-signed proof': '所有人，在发行结束后，附带 KMS 签名证明',
  'Everyone: total ÷ tokens for sale, the same for every bidder': '所有人：总额 ÷ 发售数量，每位出价者相同',
  'Who bid, and how many wallets': '谁出了价，以及共有多少钱包',
  'How a sealed launch works': '密封发行如何运作',
  '<b>Sealed bids.</b> Your gUSD amount is encrypted in your browser with Zama FHE. Snipers, copy-traders and the creator see that you bid, never how much.':
    '<b>密封出价。</b>你的 gUSD 金额在浏览器中用 Zama FHE 加密。狙击者、跟单者和创建者只能看到你出了价，永远看不到金额。',
  '<b>Caps under encryption.</b> The wallet cap is applied to the encrypted total, and any excess is refunded in the same transaction.':
    '<b>加密状态下的上限。</b>单钱包上限作用于加密后的总额，超出部分在同一笔交易中退回。',
  '<b>One public number.</b> After the deadline only the total raised is decrypted, with a proof the contract verifies. Anyone can check that the price is total ÷ supply.':
    '<b>只公开一个数字。</b>截止后只解密募集总额，并附带合约验证的证明。任何人都能核对价格 = 总额 ÷ 发售数量。',
  '<b>Same price for everyone.</b> Each bidder gets bid × supply ÷ total tokens as an encrypted balance. Below the soft cap, or with fewer than {n} bidders, everyone is refunded.':
    '<b>人人同价。</b>每位出价者获得 出价 × 发售数量 ÷ 总额 枚代币，以加密余额发放。未达软顶或出价者少于 {n} 位时，全员退款。',
  '<b>Limits, stated plainly:</b> bidder addresses are public. With exactly {n} bidders, two of them together can subtract their bids from the total and learn the third. Wallet caps limit, but cannot stop, one person bidding from many addresses.':
    '<b>坦白说明局限：</b>出价者地址是公开的。恰好 {n} 位出价者时，其中两人联手可从总额中减去自己的出价，从而得知第三人的出价。单钱包上限能限制、但无法阻止一个人用多个地址出价。',
  'Built with {p}': '基于 {p} 构建',
  Modules: '模块',
  'How it will work': '运作方式',
};
