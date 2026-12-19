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
  'Encrypt &amp; place ghost order': '加密并提交幽灵订单',
  'Encrypt &amp; place order': '加密并提交订单',
  'Trigger price (gUSD per gBNB)': '触发价格（gUSD / gBNB）',
  'spot {p}': '现价 {p}',
  'Fire when price ≤ trigger': '价格 ≤ 触发价时执行',
  'Fire when price ≥ trigger': '价格 ≥ 触发价时执行',
  'Expires after': '有效期',
  '1 day': '1 天',
  '{d} days': '{d} 天',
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

  // Ghost Agent layout
  'Pool on BscScan': '在 BscScan 查看资金池',
  Links: '链接',
  Menu: '菜单',
  'Place a sealed order': '提交密封订单',
  'The launch then runs through Flap Pool Launch on BNB Testnet with the final allocation.':
    '随后按最终分配在 BNB 测试网上通过 Flap Pool Launch 完成发行。',

  // footer + misc
  'Pool {a}': '资金池 {a}',
  'Test tokens only. No real value.': '仅限测试代币，无实际价值。',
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
  'Your sealed bid (gUSD)': '你的密封出价（gUSD）',
  'Encrypt &amp; place sealed bid': '加密并提交密封出价',
  'You can bid more than once; your total counts up to the {cap} gUSD wallet cap and anything above it is refunded at once. A bid can’t be withdrawn.':
    '你可以多次出价；总额最多按 {cap} gUSD 的单钱包上限计入，超出部分立即退回。出价不可撤回。',
  'Close &amp; finalize launch': '结束并完成发行结算',
  'Finalize with decryption proof': '用解密证明完成结算',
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
  'Built with {p}': '基于 {p} 构建',
  Modules: '模块',
  'How it will work': '运作方式',
  Whitepaper: '白皮书',
  'One-time: lets the pool take the amount you encrypt.': '仅需一次：允许资金池划转你加密的金额。',
  'Ghost order slots: {used}/{max}.': '幽灵订单名额：{used}/{max}。',
  'Anyone can close a batch once it has {n} orders and {s}s have passed.':
    '批次达到 {n} 笔订单且已过 {s} 秒后，任何人都可以关闭它。',
  'One-time: lets Ghost Launch take the amount you encrypt.': '仅需一次：允许 Ghost Launch 划转你加密的金额。',
  'Anyone can do this after the deadline.': '截止后任何人都可以执行。',
  Docs: '文档',
  'How each module works, what stays private, and where the limits are.':
    '每个模块如何运作、哪些内容保持私密，以及其局限所在。',
  'Private payments on BNB Chain: shield stablecoins once, then pay anyone without showing amounts or who paid whom.':
    'BNB Chain 上的私密支付：只需一次将稳定币转入屏蔽池，之后向任何人付款都不会公开金额或谁付给了谁。',
  'Shield, send privately and withdraw on BNB Chain with the AnomaPay SDK.':
    '使用 AnomaPay SDK 在 BNB Chain 上屏蔽资产、私密转账和提取。',
  'Payment links and one-click payouts to many people, with what stays private spelled out.':
    '支付链接和一键向多人付款，并清楚说明哪些内容保持私密。',
  'BNB Chain': 'BNB Chain',
  'Live on BNB Chain': '已在 BNB Chain 上线',
  'Ghost Pay moves real tokens on BNB Chain through AnomaPay, which is in beta. Start with a small amount.':
    'Ghost Pay 通过 AnomaPay 在 BNB Chain 上转移真实代币，AnomaPay 仍处于测试阶段。请先用小额试用。',
  'Your wallet could not switch to BNB Smart Chain. Switch the network to BNB Smart Chain (chain ID 56) in your wallet, then try again.':
    '你的钱包无法切换到 BNB Smart Chain。请在钱包中将网络切换到 BNB Smart Chain（链 ID 56），然后重试。',
  'AnomaPay is not available in your region.': 'AnomaPay 在你所在的地区不可用。',
  'AnomaPay does not support BNB Chain right now.': 'AnomaPay 目前不支持 BNB Chain。',
  'Sign once more to confirm your wallet gives the same signature every time.':
    '请再签名一次，以确认你的钱包每次都给出相同的签名。',
  'Your wallet gives a different signature each time, so it cannot reopen the same Ghost Pay account. Use another wallet, or use the AnomaPay app.':
    '你的钱包每次给出的签名都不同，因此无法重新打开同一个 Ghost Pay 账户。请换用其他钱包，或使用 AnomaPay 应用。',
  'This signature opened a different Ghost Pay account than last time on this device. Nothing was changed. Check that you are using the same wallet and account.':
    '此签名打开的 Ghost Pay 账户与上次在此设备上的不同。未做任何更改。请确认你使用的是同一个钱包和账户。',
  'Not enough shielded {s} for this payment.': '屏蔽的 {s} 不足以完成这笔付款。',
  'Not enough shielded {s} to cover the payment plus the {f} {s} fee.':
    '屏蔽的 {s} 不足以支付这笔款项加上 {f} {s} 的手续费。',
  '{k} confirmed on BNB Chain.': '{k}已在 BNB Chain 上确认。',
  '{k} failed: {e}': '{k}失败：{e}',
  'Add at least one recipient.': '请至少添加一位收款人。',
  'That is a wallet address. Ghost Pay sends to AnomaPay addresses; use Withdraw to pay a wallet.':
    '这是钱包地址。Ghost Pay 只向 AnomaPay 地址付款；要付款到钱包，请使用“提取”。',
  '{a} is not a valid AnomaPay address.': '{a} 不是有效的 AnomaPay 地址。',
  'You cannot send to your own Ghost Pay address.': '不能向你自己的 Ghost Pay 地址付款。',
  'Enter a valid amount for every recipient.': '请为每位收款人输入有效金额。',
  'Enter a valid wallet address (0x…).': '请输入有效的钱包地址（0x…）。',
  'Enter a valid amount.': '请输入有效金额。',
  'to {a}': '至 {a}',
  'to {n} people': '至 {n} 人',
  'Sent to the AnomaPay prover. Proving takes about a minute.': '已发送给 AnomaPay 证明者。生成证明约需一分钟。',
  'Your wallet holds only {a} {s}.': '你的钱包只有 {a} {s}。',
  'One-time approval: lets Permit2 move {s} when you sign a deposit.':
    '一次性授权：允许 Permit2 在你签署存款时转移 {s}。',
  'Deposit signed. AnomaPay is proving it; this takes about a minute.':
    '存款已签名。AnomaPay 正在为其生成证明，约需一分钟。',
  'The approval failed on-chain.': '授权在链上失败。',
  'Timed out waiting for the approval. If it confirms, try again.': '等待授权超时。如果之后已确认，请重试。',
  'Not enough BNB for gas on BNB Chain.': 'BNB Chain 上的 BNB 不足以支付 gas。',
  Deposit: '存入',
  'Private payment': '私密付款',
  Withdrawal: '提取',
  Done: '完成',
  Failed: '失败',
  Submitted: '已提交',
  'Proving…': '生成证明中…',
  'AnomaPay is still scanning BNB Chain for this account. New balances can take a few minutes to appear.':
    'AnomaPay 仍在为此账户扫描 BNB Chain。新余额可能需要几分钟才会显示。',
  'Your Ghost Pay account': '你的 Ghost Pay 账户',
  Lock: '锁定',
  'Your AnomaPay address': '你的 AnomaPay 地址',
  'Share it to get paid': '分享它即可收款',
  Copied: '已复制',
  'Shielded balance': '屏蔽余额',
  Refresh: '刷新',
  'Only you can see this balance. On-chain, the pool shows a total, not who owns it.':
    '只有你能看到这个余额。链上只显示池子的总额，不显示归属。',
  'AnomaPay address': 'AnomaPay 地址',
  'Remove recipient': '移除收款人',
  'Paste their address': '粘贴对方地址',
  Amount: '金额',
  'Payment request: {a} {s}. Check the address with the person who sent you the link.':
    '付款请求：{a} {s}。请与发链接给你的人核对地址。',
  'Shielded: {a} {s}': '已屏蔽：{a} {s}',
  'Add recipient': '添加收款人',
  'To wallet': '到钱包',
  'Any BNB Chain address': '任意 BNB Chain 地址',
  'A withdrawal is public: the receiving wallet and amount show on-chain. Where the money came from does not.':
    '提取是公开的：接收钱包和金额会显示在链上，但资金来源不会。',
  'Getting the fee…': '正在获取手续费…',
  Review: '核对',
  Payment: '付款',
  'AnomaPay fee': 'AnomaPay 手续费',
  'Total from shielded': '从屏蔽余额扣除合计',
  Edit: '修改',
  'Sending…': '发送中…',
  'Confirm payment': '确认付款',
  'Confirm withdrawal': '确认提取',
  'Wallet: {a} {s}': '钱包：{a} {s}',
  Max: '最大',
  'Moves {s} from your wallet into the AnomaPay pool on BNB Chain. The deposit itself is public; what you do with it after is not.':
    '将 {s} 从你的钱包转入 BNB Chain 上的 AnomaPay 池。存款本身是公开的，之后的用途不会公开。',
  'Check your wallet…': '请查看你的钱包…',
  'Shield {s}': '屏蔽 {s}',
  'Amount to ask for': '请求金额',
  'Create link': '生成链接',
  'Payment link': '付款链接',
  'Whoever opens it gets a prefilled private payment to you. The link holds your AnomaPay address and the amount, so share it only with the payer.':
    '打开链接的人会看到一笔预先填好的、付给你的私密付款。链接包含你的 AnomaPay 地址和金额，请只分享给付款人。',
  Send: '发送',
  Shield: '屏蔽',
  Request: '收款',
  'Activity on this device': '本设备上的记录',
  'Private payments': '私密付款',
  'Connect a wallet to open your Ghost Pay account. You will need BNB Chain tokens to shield.':
    '连接钱包以打开你的 Ghost Pay 账户。你需要 BNB Chain 上的代币才能屏蔽。',
  'Open Ghost Pay': '打开 Ghost Pay',
  'Your Ghost Pay account is an AnomaPay account made from a signature by this wallet. Signing is free and sends nothing.':
    '你的 Ghost Pay 账户是由此钱包的签名生成的 AnomaPay 账户。签名免费，不会发送任何交易。',
  'The same wallet always opens the same account, on any device.': '同一个钱包在任何设备上都会打开同一个账户。',
  'It is separate from an account you made on anomapay.app, but the two can pay each other.':
    '它与你在 anomapay.app 上创建的账户相互独立，但两者可以互相付款。',
  'Never sign this message on another site: it unlocks your balance.': '切勿在其他网站签署此消息：它可以解锁你的余额。',
  'Open with a signature': '签名打开',
  'AnomaPay unavailable': 'AnomaPay 不可用',
  'Try again': '重试',
  'Loading AnomaPay…': '正在加载 AnomaPay…',
  'Could not copy. Select the text and copy it by hand.': '无法复制。请选中文本手动复制。',
  'You have no shielded {s} yet. Shield some first.': '你还没有屏蔽的 {s}。请先屏蔽一些。',
  // Ghost Route
  'Live in your browser': '在你的浏览器中运行',
  'Sepolia RPC (FHE key check)': 'Sepolia RPC（FHE 密钥校验）',
  'BSC Testnet RPC': 'BSC 测试网 RPC',
  'BNB Chain RPC': 'BNB Chain RPC',
  'Zama relayer': 'Zama 中继器',
  'AnomaPay backend and prover': 'AnomaPay 后端与证明器',
  'AnomaPay indexer': 'AnomaPay 索引器',
  'Web fonts': '网页字体',
  'IP check': 'IP 检测',
  'This site': '本站',
  'Blocked by Ghost Route strict mode: {host} could not be reached through the Nym mixnet.':
    '已被 Ghost Route 严格模式拦截：无法通过 Nym 混合网络访问 {host}。',
  'Strict mode: direct requests were skipped, so only mixnet numbers are shown.':
    '严格模式：已跳过直连请求，因此只显示混合网络的数据。',
  'Starting the Nym tunnel…': '正在启动 Nym 隧道…',
  'Checking your IP address directly…': '正在直连检测你的 IP 地址…',
  'Checking your IP address through the mixnet…': '正在通过混合网络检测你的 IP 地址…',
  'Timing {flow} ({n} of {total})…': '正在测量 {flow}（第 {n} 次，共 {total} 次）…',
  Off: '关闭',
  'Requests go straight to each server, which sees your IP address. Flows are still listed below.':
    '请求直接发往各个服务器，服务器能看到你的 IP 地址。下方仍会列出所有流量。',
  Mixnet: '混合网络',
  'Requests go through the Nym mixnet. If the mixnet can’t carry one, it goes direct and is counted as direct.':
    '请求通过 Nym 混合网络发送。混合网络无法承载的请求会直连发送，并计为直连。',
  Strict: '严格',
  'Requests go through the Nym mixnet or not at all. WebSockets and other direct channels are blocked, so some wallets that connect by QR code won’t work.':
    '请求只通过 Nym 混合网络发送，否则不发送。WebSocket 等直连通道会被拦截，因此部分扫码连接的钱包将无法使用。',
  Connected: '已连接',
  'Tunnel up in {t}': '隧道建立耗时 {t}',
  Connecting: '连接中',
  'Finding a gateway and an exit. This can take up to a minute.': '正在寻找网关和出口节点，最多可能需要一分钟。',
  'Not started': '未启动',
  Routing: '路由',
  'Changing the mode reloads the page, so the new mode covers every request from the start.':
    '切换模式会重新加载页面，让新模式从第一个请求起就生效。',
  'Nym tunnel': 'Nym 隧道',
  'Not routed (same site)': '不经路由（同站）',
  '{n} mixnet': '{n} 次混合网络',
  '{n} direct': '{n} 次直连',
  '{n} blocked': '{n} 次拦截',
  '{n} failed': '{n} 次失败',
  'Ghost Route is off: every flow above shows your IP address to its server.':
    'Ghost Route 已关闭：上面每条流量都会向其服务器暴露你的 IP 地址。',
  '{n} flows went direct. Turn on Strict to block them.': '有 {n} 条流量直连发出。开启严格模式可拦截它们。',
  'No request left this page outside the mixnet.': '本页没有任何请求绕过混合网络。',
  'Every flow this page opened': '本页发起的所有流量',
  Flow: '流量',
  Route: '路由',
  Latency: '延迟',
  'No requests yet.': '暂无请求。',
  'Not routed by Ghost Route': 'Ghost Route 不覆盖的流量',
  'The page itself and its web fonts, which load before Ghost Route starts.':
    '页面本身及其网页字体，它们在 Ghost Route 启动前加载。',
  'Transactions you sign: your wallet sends them through its own RPC.':
    '你签名的交易：由你的钱包通过它自己的 RPC 发送。',
  'The Nym client’s own connections to the Nym API and its entry gateway. They show that you use Nym, not what you do.':
    'Nym 客户端自身与 Nym API 及入口网关的连接。它们只能看出你在使用 Nym，看不出你在做什么。',
  'Your IP, direct': '你的 IP（直连）',
  'Your IP, through Nym': '你的 IP（经 Nym）',
  'Both are the same: the mixnet did not hide your address.': '两者相同：混合网络没有隐藏你的地址。',
  'Servers reached through Nym see the second address, not yours.':
    '通过 Nym 访问的服务器看到的是第二个地址，而不是你的。',
  Direct: '直连',
  'Nym mixnet': 'Nym 混合网络',
  'Median of {n} requests each. Tunnel setup took {t}.': '每项取 {n} 次请求的中位数。隧道建立耗时 {t}。',
  'Copy as Markdown': '复制为 Markdown',
  'Download JSON': '下载 JSON',
  'Measures your IP address and the latency of three flows through the mixnet. Strict mode skips the direct comparison.':
    '通过混合网络测量你的 IP 地址和三条流量的延迟。严格模式会跳过直连对比。',
  'Compares the IP address servers see and the latency of three flows, direct and through the mixnet. The direct requests show your IP address to those servers.':
    '对比服务器看到的 IP 地址，以及三条流量在直连和经混合网络时的延迟。直连请求会向这些服务器暴露你的 IP 地址。',
  'Routing report': '路由报告',
  'Run again': '再次运行',
  'Run the report': '运行报告',
  'The report could not run: {e}': '报告无法运行：{e}',
  'Report copied.': '报告已复制。',
  'Could not copy. Download the JSON instead.': '无法复制。请改为下载 JSON。',
  'Ghost Route': 'Ghost Route',
  'Nym · strict': 'Nym · 严格',
  Nym: 'Nym',
  'Reload and retry': '重新加载并重试',
};
