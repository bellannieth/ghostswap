// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, euint128, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {GhostToken} from "./GhostToken.sol";
import {GhostPool} from "./GhostPool.sol";
import {GhostPoolFactory} from "./GhostPoolFactory.sol";

/// @title GhostLaunch
/// @notice Fair meme-token launches with sealed bids.
///
///         Anyone can create a launch: a new confidential token, a public sale supply, a soft cap and a
///         per-wallet cap. While the launch is open, bidders commit gUSD with ENCRYPTED amounts. Nobody,
///         including the creator, sees how much anyone bid, so there is no whale to copy, no size to front-run
///         and no reason to race for the first block.
///
///         The rules are public and enforced by this contract:
///         - Each wallet's total is capped at `walletCap`. The cap is applied under encryption and any excess
///           is refunded in the same transaction, so a capped bid looks exactly like any other bid.
///         - When the launch ends, only the TOTAL raised is decrypted, with a KMS proof this contract checks.
///         - If at least MIN_BIDDERS wallets bid and the total reaches `softCap`, everyone pays the same price
///           (total / saleSupply): each bidder receives contribution * saleSupply / total tokens, paid as an
///           encrypted balance only they can read. The creator receives the total raised.
///         - On success, `liquidityBps` of the raise is paired with freshly minted tokens AT THE LAUNCH PRICE and
///           seeds a new Ghost Swap pool, so the token trades in sealed batches from its first block. That
///           liquidity is locked: no one, including the creator, can withdraw it. The creator receives the rest.
///         - Otherwise every bidder is refunded in full.
///
/// @dev Privacy limits, stated plainly: who bid is public (addresses), how many wallets bid is public, and the
///      total is public after the launch ends. With exactly MIN_BIDDERS wallets, two colluding bidders can
///      subtract their own bids from the total and learn the third. Wallet caps limit, but cannot stop, one
///      person splitting a bid across many addresses. See README, "Ghost Launch".
contract GhostLaunch is ZamaMultiChainConfig {
    // ------------------------------------------------------------------ config

    /// @notice A launch with fewer bidders than this refunds everyone, so a single total cannot reveal a bid.
    uint32 public constant MIN_BIDDERS = 3;
    /// @notice Bound on bidders per launch, so the bidder list stays readable.
    uint32 public constant MAX_BIDDERS = 200;
    uint64 public constant MIN_DURATION = 1 minutes;
    uint64 public constant MAX_DURATION = 7 days;
    /// @notice Most of the raise that can go into the launch's Ghost Swap pool (50%).
    uint16 public constant MAX_LIQUIDITY_BPS = 5_000;

    /// @notice The token bids are paid in (gUSD on BSC Testnet).
    GhostToken public immutable quote;
    /// @notice Deploys the Ghost Swap pool for each successful launch.
    GhostPoolFactory public immutable poolFactory;
    /// @notice Minimum seconds a batch stays open in launch pools.
    uint64 public immutable poolBatchSeconds;

    // ------------------------------------------------------------------ state

    enum State {
        Open,
        Closing,
        Succeeded,
        Failed
    }

    struct Launch {
        address creator;
        GhostToken token;
        uint64 saleSupply; // tokens sold to bidders
        uint64 creatorSupply; // tokens minted to the creator on success (public)
        uint64 softCap; // minimum total raise in quote units
        uint64 walletCap; // maximum counted contribution per wallet
        uint64 endsAt;
        uint32 bidders;
        State state;
        euint64 raised; // encrypted running total
        uint64 totalRaised; // public once finalized
        uint16 liquidityBps; // share of the raise that seeds the Ghost Swap pool, in basis points
        GhostPool pool; // the launch's Ghost Swap pool, set on success (zero if no liquidity)
    }

    Launch[] private _launches;
    mapping(uint256 id => mapping(address bidder => euint64)) private _contribution;
    mapping(uint256 id => mapping(address bidder => bool)) public hasBid;
    mapping(uint256 id => mapping(address bidder => bool)) public claimed;
    mapping(uint256 id => address[]) private _bidders;

    // ------------------------------------------------------------------ events

    event LaunchCreated(
        uint256 indexed id,
        address indexed creator,
        address token,
        uint64 saleSupply,
        uint64 creatorSupply,
        uint64 softCap,
        uint64 walletCap,
        uint64 endsAt
    );
    event BidPlaced(uint256 indexed id, address indexed bidder);
    event LaunchClosed(uint256 indexed id, bytes32 raisedHandle);
    event LaunchSucceeded(uint256 indexed id, uint64 totalRaised, uint64 saleSupply);
    event LaunchFailed(uint256 indexed id, uint64 totalRaised, uint32 bidders);
    event Claimed(uint256 indexed id, address indexed bidder, bool refund);
    event PoolSeeded(uint256 indexed id, address indexed pool, uint64 tokens, uint64 quoteAmount);

    // ------------------------------------------------------------------ errors

    error BadParams();
    error UnknownLaunch();
    error WrongState();
    error Ended();
    error NotEnded(uint64 endsAt);
    error TooManyBidders();
    error NoBid();
    error AlreadyClaimed();

    constructor(GhostToken quote_, GhostPoolFactory poolFactory_, uint64 poolBatchSeconds_) {
        quote = quote_;
        poolFactory = poolFactory_;
        poolBatchSeconds = poolBatchSeconds_;
    }

    // ------------------------------------------------------------------ views

    function launchCount() external view returns (uint256) {
        return _launches.length;
    }

    function getLaunch(uint256 id) external view returns (Launch memory) {
        if (id >= _launches.length) revert UnknownLaunch();
        return _launches[id];
    }

    function biddersOf(uint256 id) external view returns (address[] memory) {
        return _bidders[id];
    }

    /// @notice Encrypted contribution of a bidder. Only the bidder (and this contract) can decrypt it.
    function contributionOf(uint256 id, address bidder) external view returns (euint64) {
        return _contribution[id][bidder];
    }

    /// @notice Price per whole token in quote units (6 decimals), once a launch has succeeded.
    function priceOf(uint256 id) external view returns (uint256) {
        Launch storage l = _launches[id];
        if (l.state != State.Succeeded) return 0;
        return (uint256(l.totalRaised) * 1e6) / l.saleSupply;
    }

    // ------------------------------------------------------------------ lifecycle

    /// @notice Create a launch and its confidential token. Nothing is minted until the launch succeeds.
    /// @param liquidityBps share of the raise, in basis points (at most MAX_LIQUIDITY_BPS), that seeds a Ghost Swap
    ///        pool at the launch price when the launch succeeds. 0 opens no pool.
    function createLaunch(
        string calldata name,
        string calldata symbol,
        uint64 saleSupply,
        uint64 creatorSupply,
        uint64 softCap,
        uint64 walletCap,
        uint64 duration,
        uint16 liquidityBps
    ) external returns (uint256 id) {
        if (
            bytes(name).length == 0 ||
            bytes(name).length > 32 ||
            bytes(symbol).length == 0 ||
            bytes(symbol).length > 10 ||
            saleSupply == 0 ||
            walletCap == 0 ||
            softCap == 0 ||
            liquidityBps > MAX_LIQUIDITY_BPS ||
            // creator + sale + the most the pool can be minted must fit the token's uint64 supply
            uint256(creatorSupply) + saleSupply + (uint256(saleSupply) * liquidityBps) / 10_000 > type(uint64).max ||
            duration < MIN_DURATION ||
            duration > MAX_DURATION
        ) revert BadParams();

        GhostToken token = new GhostToken(name, symbol, 0);
        euint64 zero = FHE.asEuint64(0);
        FHE.allowThis(zero);

        id = _launches.length;
        uint64 endsAt = uint64(block.timestamp) + duration;
        _launches.push(
            Launch({
                creator: msg.sender,
                token: token,
                saleSupply: saleSupply,
                creatorSupply: creatorSupply,
                softCap: softCap,
                walletCap: walletCap,
                endsAt: endsAt,
                bidders: 0,
                state: State.Open,
                raised: zero,
                totalRaised: 0,
                liquidityBps: liquidityBps,
                pool: GhostPool(address(0))
            })
        );
        emit LaunchCreated(id, msg.sender, address(token), saleSupply, creatorSupply, softCap, walletCap, endsAt);
    }

    /// @notice Commit an encrypted amount of quote tokens. Bids add up; the wallet's total is capped at
    ///         walletCap and any excess is refunded at once. A bid larger than your balance moves zero.
    /// @dev This contract must be an operator on the quote token for the bidder (quote.setOperator).
    function bid(uint256 id, externalEuint64 encAmount, bytes calldata inputProof) external {
        Launch storage l = _get(id);
        if (l.state != State.Open) revert WrongState();
        if (block.timestamp >= l.endsAt) revert Ended();

        if (!hasBid[id][msg.sender]) {
            if (l.bidders >= MAX_BIDDERS) revert TooManyBidders();
            hasBid[id][msg.sender] = true;
            l.bidders += 1;
            _bidders[id].push(msg.sender);
            FHE.allowThis(_contribution[id][msg.sender] = FHE.asEuint64(0));
        }

        euint64 amount = FHE.fromExternal(encAmount, inputProof);
        FHE.allowTransient(amount, address(quote));
        euint64 moved = quote.confidentialTransferFrom(msg.sender, address(this), amount);

        euint64 prev = _contribution[id][msg.sender];
        euint64 room = FHE.sub(FHE.asEuint64(l.walletCap), prev); // prev <= walletCap always holds
        euint64 accepted = FHE.min(moved, room);
        euint64 excess = FHE.sub(moved, accepted);

        // Always send a refund, even of zero, so a capped bid is indistinguishable from any other.
        FHE.allowTransient(excess, address(quote));
        quote.confidentialTransfer(msg.sender, excess);

        euint64 next = FHE.add(prev, accepted);
        _contribution[id][msg.sender] = next;
        FHE.allowThis(next);
        FHE.allow(next, msg.sender);

        l.raised = FHE.add(l.raised, accepted);
        FHE.allowThis(l.raised);

        emit BidPlaced(id, msg.sender);
    }

    /// @notice End a launch after its deadline. With too few bidders it fails at once; otherwise only the
    ///         encrypted total is made publicly decryptable. Anyone can call this.
    function close(uint256 id) external {
        Launch storage l = _get(id);
        if (l.state != State.Open) revert WrongState();
        if (block.timestamp < l.endsAt) revert NotEnded(l.endsAt);

        if (l.bidders < MIN_BIDDERS) {
            l.state = State.Failed;
            emit LaunchFailed(id, 0, l.bidders);
            return;
        }
        l.state = State.Closing;
        FHE.makePubliclyDecryptable(l.raised);
        emit LaunchClosed(id, FHE.toBytes32(l.raised));
    }

    /// @notice Settle a closed launch with the decrypted total and the KMS proof. Anyone can call this; the
    ///         proof makes a wrong total impossible.
    function finalize(uint256 id, bytes calldata abiEncodedTotal, bytes calldata decryptionProof) external {
        Launch storage l = _get(id);
        if (l.state != State.Closing) revert WrongState();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(l.raised);
        FHE.checkSignatures(handles, abiEncodedTotal, decryptionProof);
        uint64 total = abi.decode(abiEncodedTotal, (uint64));
        l.totalRaised = total;

        if (total < l.softCap) {
            l.state = State.Failed;
            emit LaunchFailed(id, total, l.bidders);
            return;
        }

        l.state = State.Succeeded;
        l.token.mint(address(this), l.saleSupply);
        if (l.creatorSupply > 0) l.token.mint(l.creator, l.creatorSupply);

        uint64 toPool = _seedPool(id, l, total);

        euint64 proceeds = FHE.asEuint64(total - toPool);
        FHE.allowTransient(proceeds, address(quote));
        quote.confidentialTransfer(l.creator, proceeds);

        emit LaunchSucceeded(id, total, l.saleSupply);
    }

    /// @notice Pay a bidder: tokens if the launch succeeded, a full refund if it failed. Anyone can call this
    ///         for any bidder; the payment always goes to the bidder.
    function claim(uint256 id, address bidder) public {
        Launch storage l = _get(id);
        if (!hasBid[id][bidder]) revert NoBid();
        if (claimed[id][bidder]) revert AlreadyClaimed();
        bool refund;
        if (l.state == State.Succeeded) {
            refund = false;
        } else if (l.state == State.Failed) {
            refund = true;
        } else {
            revert WrongState();
        }
        claimed[id][bidder] = true;

        euint64 c = _contribution[id][bidder];
        if (refund) {
            FHE.allowTransient(c, address(quote));
            quote.confidentialTransfer(bidder, c);
        } else {
            // contribution * saleSupply / total, with a 128-bit intermediate. Rounds down; dust stays here.
            euint128 wide = FHE.mul(FHE.asEuint128(c), uint128(l.saleSupply));
            euint64 tokens = FHE.asEuint64(FHE.div(wide, uint128(l.totalRaised)));
            FHE.allowTransient(tokens, address(l.token));
            l.token.confidentialTransfer(bidder, tokens);
        }
        emit Claimed(id, bidder, refund);
    }

    function claimMany(uint256 id, address[] calldata bidders) external {
        for (uint256 i = 0; i < bidders.length; i++) claim(id, bidders[i]);
    }

    // ------------------------------------------------------------------ internals

    /// @dev Opens a Ghost Swap pool (token / quote) seeded with liquidityBps of the raise and enough new tokens to
    ///      match the launch price, so the first batch trades where the sale ended. The pool's only owner is this
    ///      contract, which initializes it once and has no way to take liquidity out. Returns the quote amount used.
    function _seedPool(uint256 id, Launch storage l, uint64 total) private returns (uint64 quoteAmount) {
        quoteAmount = uint64((uint256(total) * l.liquidityBps) / 10_000);
        // tokens / quoteAmount == saleSupply / total, rounded down (the pool opens at or a hair above sale price)
        uint64 tokens = uint64((uint256(l.saleSupply) * quoteAmount) / total);
        if (quoteAmount == 0 || tokens == 0) return 0;

        GhostPool pool = poolFactory.create(l.token, quote, poolBatchSeconds, address(this));
        l.pool = pool;
        l.token.mint(address(pool), tokens);
        euint64 seed = FHE.asEuint64(quoteAmount);
        FHE.allowTransient(seed, address(quote));
        quote.confidentialTransfer(address(pool), seed);
        pool.initialize(tokens, quoteAmount);
        emit PoolSeeded(id, address(pool), tokens, quoteAmount);
    }

    function _get(uint256 id) private view returns (Launch storage) {
        if (id >= _launches.length) revert UnknownLaunch();
        return _launches[id];
    }
}
