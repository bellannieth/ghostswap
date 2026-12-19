// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, euint128, ebool, externalEuint64, externalEbool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {GhostToken} from "./GhostToken.sol";

/// @title GhostPool
/// @notice A sealed-batch exchange between two confidential tokens.
///
///         Trades are never executed one by one. Orders collect in a batch with encrypted amounts in BOTH
///         directions, so an observer sees that an address traded but not which way or how much. When the batch
///         closes, only the two batch totals are decrypted. Opposite flows are matched against each other at the
///         pool's spot price with no fee, and only the net leftover trades against the pool's reserves. Everyone
///         on the same side of a batch gets the same price, and each trader claims an encrypted payout.
///
///         Because nobody can see an order before the batch closes, and nobody can trade between orders,
///         there is nothing to front-run or sandwich.
///
///         Ghost orders (hidden stop-loss / take-profit): the trader deposits funds with an ENCRYPTED trigger
///         price and an ENCRYPTED direction (above / below). At every batch close, each live ghost order is
///         compared with the spot price under encryption, and it adds either its funds or zero to the batch.
///         The result is a normal encrypted order, so nobody, including the pool, learns the trigger price or
///         when it fired.
///
/// @dev Privacy limit, stated plainly: the batch totals are public. If every other order in a batch belongs to
///      one party, that party can subtract its own orders and learn the rest. MIN_ORDERS raises the cost of
///      this, but cannot rule out one person controlling several addresses. See README, "Threat model".
contract GhostPool is ZamaMultiChainConfig {
    // ------------------------------------------------------------------ config

    /// @notice Fee charged on the net amount that trades against reserves (0.30%). Matched flow pays no fee.
    uint256 public constant FEE_BPS = 30;
    /// @notice Market orders a batch needs before it can close.
    uint32 public constant MIN_ORDERS = 3;
    /// @notice Hard cap on orders per batch, so settling and claiming stay bounded.
    uint32 public constant MAX_ORDERS = 48;
    /// @notice Most ghost orders that can be live at once (each is evaluated at every batch close).
    uint256 public constant MAX_GHOSTS = 10;
    /// @notice Most live ghost orders per address, so one address cannot fill every slot.
    uint256 public constant MAX_GHOSTS_PER_TRADER = 2;
    /// @notice Longest a ghost order can stay live.
    uint256 public constant MAX_GHOST_LIFETIME = 7 days;
    /// @notice Price scale: spot price is token1 per token0, times 1e6.
    uint256 public constant PRICE_SCALE = 1e6;

    GhostToken public immutable token0;
    GhostToken public immutable token1;
    address public immutable owner;
    /// @notice Minimum seconds a batch stays open, so orders can gather.
    uint64 public immutable batchSeconds;

    // ------------------------------------------------------------------ state

    uint64 public reserve0;
    uint64 public reserve1;

    enum BatchState {
        Open,
        Closing,
        Settled
    }

    struct Batch {
        BatchState state;
        uint64 openedAt;
        uint32 marketOrders; // orders placed by traders (ghost evaluations are not counted)
        euint64 in0; // encrypted total of token0 sold into this batch
        euint64 in1; // encrypted total of token1 sold into this batch
        uint64 total0; // public after settlement
        uint64 total1;
        // Payout ratios after settlement:
        //   a seller of token0 receives amount0 * num0 / den0 of token1
        //   a seller of token1 receives amount1 * num1 / den1 of token0
        uint128 num0;
        uint128 den0;
        uint128 num1;
        uint128 den1;
        uint64 priceAfter; // spot price after settlement, PRICE_SCALE
    }

    struct Order {
        address trader;
        uint64 batchId;
        bool claimed;
        bool cancelled;
        uint64 ghostId; // 0 for a market order, otherwise the ghost order that produced it
        euint64 amount0;
        euint64 amount1;
    }

    struct Ghost {
        address trader;
        uint64 expiresAt;
        bool closed; // cancelled or withdrawn
        euint64 remaining0;
        euint64 remaining1;
        euint64 trigger; // encrypted trigger price, PRICE_SCALE
        ebool above; // encrypted: true = fire when spot >= trigger, false = fire when spot <= trigger
    }

    uint64 public currentBatch;
    mapping(uint64 => Batch) private _batches;
    Order[] private _orders;
    Ghost[] private _ghosts;
    uint64[] private _liveGhosts;
    mapping(address trader => uint256) public liveGhostsOf;

    bool public initialized;

    // ------------------------------------------------------------------ events

    event Initialized(uint64 reserve0, uint64 reserve1);
    event OrderPlaced(uint256 indexed orderId, address indexed trader, uint64 indexed batchId, uint64 ghostId);
    event OrderCancelled(uint256 indexed orderId, address indexed trader);
    event GhostPlaced(uint64 indexed ghostId, address indexed trader, uint64 expiresAt);
    event GhostClosed(uint64 indexed ghostId, address indexed trader);
    event BatchClosed(uint64 indexed batchId, bytes32 in0Handle, bytes32 in1Handle, uint64 spotPrice);
    event BatchSettled(
        uint64 indexed batchId,
        uint64 total0,
        uint64 total1,
        uint64 matched0,
        uint64 matched1,
        uint64 reserve0,
        uint64 reserve1,
        uint64 priceAfter
    );
    event Claimed(uint256 indexed orderId, address indexed trader);

    // ------------------------------------------------------------------ errors

    error NotOwner();
    error AlreadyInitialized();
    error NotInitialized();
    error BadReserves();
    error BatchFull();
    error BatchNotReady(uint32 orders, uint64 opensUntil);
    error WrongBatchState();
    error NotYourOrder();
    error AlreadyDone();
    error TooManyGhosts();
    error BadExpiry();
    error UnknownId();

    /// @param owner_ the only address that can call initialize (the deployer, or Ghost Launch for a launch pool)
    constructor(GhostToken token0_, GhostToken token1_, uint64 batchSeconds_, address owner_) {
        token0 = token0_;
        token1 = token1_;
        batchSeconds = batchSeconds_;
        owner = owner_;
        // Placeholder so that real ghost ids start at 1 (0 means "market order").
        _ghosts.push();
        _batches[0].openedAt = uint64(block.timestamp);
    }

    // ------------------------------------------------------------------ setup

    /// @notice Record the seed liquidity. The owner must first mint exactly these amounts to this contract.
    function initialize(uint64 r0, uint64 r1) external {
        if (msg.sender != owner) revert NotOwner();
        if (initialized) revert AlreadyInitialized();
        if (r0 == 0 || r1 == 0) revert BadReserves();
        initialized = true;
        reserve0 = r0;
        reserve1 = r1;
        emit Initialized(r0, r1);
    }

    // ------------------------------------------------------------------ views

    /// @notice Spot price: token1 per token0, scaled by PRICE_SCALE.
    function spotPrice() public view returns (uint64) {
        if (reserve0 == 0) return 0;
        return uint64((uint256(reserve1) * PRICE_SCALE) / reserve0);
    }

    function getBatch(uint64 id) external view returns (Batch memory) {
        return _batches[id];
    }

    function orderCount() external view returns (uint256) {
        return _orders.length;
    }

    function getOrder(uint256 id) external view returns (Order memory) {
        if (id >= _orders.length) revert UnknownId();
        return _orders[id];
    }

    function ghostCount() external view returns (uint256) {
        return _ghosts.length - 1;
    }

    function getGhost(uint64 id) external view returns (Ghost memory) {
        if (id == 0 || id >= _ghosts.length) revert UnknownId();
        return _ghosts[id];
    }

    function liveGhosts() external view returns (uint64[] memory) {
        return _liveGhosts;
    }

    /// @notice Whether the open batch can be closed right now, and why not if it cannot.
    function canClose() public view returns (bool ready, uint32 orders, uint64 openUntil) {
        Batch storage b = _batches[currentBatch];
        orders = b.marketOrders;
        openUntil = b.openedAt + batchSeconds;
        ready = initialized && orders >= MIN_ORDERS && block.timestamp >= openUntil;
    }

    // ------------------------------------------------------------------ trading

    /// @notice Place a sealed market order into the open batch. Both amounts are encrypted, so the direction is
    ///         hidden too: to sell token0, encrypt (x, 0); to sell token1, encrypt (0, y).
    /// @dev The pool must be an operator on both tokens for the trader (token.setOperator(pool, until)).
    ///      If the trader cannot afford an amount, the token moves zero and the order counts as zero.
    function placeOrder(
        externalEuint64 encAmount0,
        externalEuint64 encAmount1,
        bytes calldata inputProof
    ) external returns (uint256 orderId) {
        if (!initialized) revert NotInitialized();
        Batch storage b = _batches[currentBatch];
        if (b.marketOrders >= MAX_ORDERS) revert BatchFull();

        (euint64 got0, euint64 got1) = _pull(
            msg.sender,
            FHE.fromExternal(encAmount0, inputProof),
            FHE.fromExternal(encAmount1, inputProof)
        );

        b.marketOrders += 1;
        orderId = _addOrder(b, msg.sender, 0, got0, got1);
    }

    /// @notice Withdraw an order from a batch that has not closed yet.
    function cancelOrder(uint256 orderId) external {
        if (orderId >= _orders.length) revert UnknownId();
        Order storage o = _orders[orderId];
        if (o.trader != msg.sender) revert NotYourOrder();
        if (o.cancelled || o.claimed) revert AlreadyDone();
        if (o.ghostId != 0) revert NotYourOrder(); // ghost evaluations are refunded through cancelGhost
        Batch storage b = _batches[o.batchId];
        if (b.state != BatchState.Open) revert WrongBatchState();

        o.cancelled = true;
        b.marketOrders -= 1;
        b.in0 = FHE.sub(b.in0, o.amount0);
        b.in1 = FHE.sub(b.in1, o.amount1);
        FHE.allowThis(b.in0);
        FHE.allowThis(b.in1);
        _pay(msg.sender, o.amount0, o.amount1);
        emit OrderCancelled(orderId, msg.sender);
    }

    /// @notice Place a ghost order: funds that join a batch only when the spot price crosses an encrypted trigger.
    /// @param above encrypted direction: true fires when spot >= trigger (take-profit / buy breakout),
    ///              false fires when spot <= trigger (stop-loss / buy the dip).
    function placeGhost(
        externalEuint64 encAmount0,
        externalEuint64 encAmount1,
        externalEuint64 encTrigger,
        externalEbool above,
        bytes calldata inputProof,
        uint64 expiresAt
    ) external returns (uint64 ghostId) {
        if (!initialized) revert NotInitialized();
        if (_liveGhosts.length >= MAX_GHOSTS || liveGhostsOf[msg.sender] >= MAX_GHOSTS_PER_TRADER) {
            revert TooManyGhosts();
        }
        if (expiresAt <= block.timestamp || expiresAt > block.timestamp + MAX_GHOST_LIFETIME) revert BadExpiry();

        (euint64 got0, euint64 got1) = _pull(
            msg.sender,
            FHE.fromExternal(encAmount0, inputProof),
            FHE.fromExternal(encAmount1, inputProof)
        );
        euint64 trig = FHE.fromExternal(encTrigger, inputProof);
        ebool up = FHE.fromExternal(above, inputProof);

        FHE.allowThis(trig);
        FHE.allow(trig, msg.sender);
        FHE.allowThis(up);
        FHE.allow(up, msg.sender);

        ghostId = uint64(_ghosts.length);
        _ghosts.push(
            Ghost({
                trader: msg.sender,
                expiresAt: expiresAt,
                closed: false,
                remaining0: got0,
                remaining1: got1,
                trigger: trig,
                above: up
            })
        );
        _liveGhosts.push(ghostId);
        liveGhostsOf[msg.sender] += 1;
        emit GhostPlaced(ghostId, msg.sender, expiresAt);
    }

    /// @notice Cancel a ghost order (or withdraw what is left after it fired or expired). Refunds the encrypted
    ///         remainder, which is zero if the order already fired.
    function cancelGhost(uint64 ghostId) external {
        if (ghostId == 0 || ghostId >= _ghosts.length) revert UnknownId();
        Ghost storage g = _ghosts[ghostId];
        if (g.trader != msg.sender) revert NotYourOrder();
        if (g.closed) revert AlreadyDone();

        g.closed = true;
        _removeLive(ghostId);
        euint64 r0 = g.remaining0;
        euint64 r1 = g.remaining1;
        g.remaining0 = FHE.asEuint64(0);
        g.remaining1 = FHE.asEuint64(0);
        FHE.allowThis(g.remaining0);
        FHE.allowThis(g.remaining1);
        _pay(msg.sender, r0, r1);
        emit GhostClosed(ghostId, msg.sender);
    }

    // ------------------------------------------------------------------ batch lifecycle

    /// @notice Seal the open batch: evaluate live ghost orders, freeze the batch and make its two totals
    ///         publicly decryptable. A new batch opens immediately. Anyone can call this.
    function closeBatch() external {
        (bool ready, uint32 orders, uint64 openUntil) = canClose();
        if (!ready) revert BatchNotReady(orders, openUntil);

        uint64 id = currentBatch;
        Batch storage b = _batches[id];
        uint64 spot = spotPrice();

        _evaluateGhosts(b, id, spot);

        b.state = BatchState.Closing;
        FHE.makePubliclyDecryptable(b.in0);
        FHE.makePubliclyDecryptable(b.in1);

        currentBatch = id + 1;
        _batches[id + 1].openedAt = uint64(block.timestamp);

        emit BatchClosed(id, FHE.toBytes32(b.in0), FHE.toBytes32(b.in1), spot);
    }

    /// @notice Settle a closed batch with the decrypted totals and the KMS decryption proof from the relayer.
    ///         Anyone can call this; the proof makes a wrong total impossible.
    function settleBatch(uint64 id, bytes calldata abiEncodedTotals, bytes calldata decryptionProof) external {
        Batch storage b = _batches[id];
        if (b.state != BatchState.Closing) revert WrongBatchState();

        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(b.in0);
        handles[1] = FHE.toBytes32(b.in1);
        FHE.checkSignatures(handles, abiEncodedTotals, decryptionProof);
        (uint64 a, uint64 c) = abi.decode(abiEncodedTotals, (uint64, uint64));

        _settle(b, id, a, c);
    }

    /// @notice Send a settled order's encrypted payout to its trader. Anyone can call this for any order.
    function claim(uint256 orderId) public {
        if (orderId >= _orders.length) revert UnknownId();
        Order storage o = _orders[orderId];
        if (o.claimed || o.cancelled) revert AlreadyDone();
        Batch storage b = _batches[o.batchId];
        if (b.state != BatchState.Settled) revert WrongBatchState();
        o.claimed = true;

        // Sellers of token0 are paid in token1 and vice versa.
        euint64 out1 = _scale(o.amount0, b.num0, b.den0);
        euint64 out0 = _scale(o.amount1, b.num1, b.den1);
        _pay(o.trader, out0, out1);
        emit Claimed(orderId, o.trader);
    }

    function claimMany(uint256[] calldata orderIds) external {
        for (uint256 i = 0; i < orderIds.length; i++) claim(orderIds[i]);
    }

    // ------------------------------------------------------------------ internals

    function _pull(address from, euint64 amt0, euint64 amt1) private returns (euint64 got0, euint64 got1) {
        FHE.allowTransient(amt0, address(token0));
        FHE.allowTransient(amt1, address(token1));
        got0 = token0.confidentialTransferFrom(from, address(this), amt0);
        got1 = token1.confidentialTransferFrom(from, address(this), amt1);
        FHE.allowThis(got0);
        FHE.allowThis(got1);
        FHE.allow(got0, from);
        FHE.allow(got1, from);
    }

    function _pay(address to, euint64 amt0, euint64 amt1) private {
        FHE.allowTransient(amt0, address(token0));
        FHE.allowTransient(amt1, address(token1));
        token0.confidentialTransfer(to, amt0);
        token1.confidentialTransfer(to, amt1);
    }

    function _addOrder(
        Batch storage b,
        address trader,
        uint64 ghostId,
        euint64 amt0,
        euint64 amt1
    ) private returns (uint256 orderId) {
        b.in0 = FHE.add(b.in0, amt0);
        b.in1 = FHE.add(b.in1, amt1);
        FHE.allowThis(b.in0);
        FHE.allowThis(b.in1);

        orderId = _orders.length;
        _orders.push(
            Order({
                trader: trader,
                batchId: currentBatch,
                claimed: false,
                cancelled: false,
                ghostId: ghostId,
                amount0: amt0,
                amount1: amt1
            })
        );
        emit OrderPlaced(orderId, trader, currentBatch, ghostId);
    }

    /// @dev Every live ghost adds an order to the batch. The order holds the ghost's funds if the trigger fired
    ///      and zero otherwise, so observers see the same thing either way. Expired ghosts stop being evaluated
    ///      but keep their funds until the owner calls cancelGhost.
    function _evaluateGhosts(Batch storage b, uint64, uint64 spot) private {
        uint256 i = 0;
        while (i < _liveGhosts.length) {
            uint64 gid = _liveGhosts[i];
            Ghost storage g = _ghosts[gid];
            if (block.timestamp > g.expiresAt) {
                _liveGhosts[i] = _liveGhosts[_liveGhosts.length - 1];
                _liveGhosts.pop();
                liveGhostsOf[g.trader] -= 1;
                continue;
            }

            ebool fireUp = FHE.le(g.trigger, spot); // spot >= trigger
            ebool fireDown = FHE.ge(g.trigger, spot); // spot <= trigger
            ebool fire = FHE.select(g.above, fireUp, fireDown);

            euint64 zero = FHE.asEuint64(0);
            euint64 add0 = FHE.select(fire, g.remaining0, zero);
            euint64 add1 = FHE.select(fire, g.remaining1, zero);
            g.remaining0 = FHE.sub(g.remaining0, add0);
            g.remaining1 = FHE.sub(g.remaining1, add1);
            FHE.allowThis(g.remaining0);
            FHE.allowThis(g.remaining1);
            FHE.allow(g.remaining0, g.trader);
            FHE.allow(g.remaining1, g.trader);

            FHE.allowThis(add0);
            FHE.allowThis(add1);
            FHE.allow(add0, g.trader);
            FHE.allow(add1, g.trader);
            _addOrder(b, g.trader, gid, add0, add1);
            i++;
        }
    }

    function _settle(Batch storage b, uint64 id, uint64 a, uint64 c) private {
        uint256 r0 = reserve0;
        uint256 r1 = reserve1;
        uint256 matched0;
        uint256 matched1;

        if (a * r1 >= c * r0) {
            // More token0 is sold than token1 (by value). All token1 sellers are matched at spot.
            matched1 = c;
            matched0 = (uint256(c) * r0) / r1;
            uint256 rest = a - matched0;
            uint256 out1 = _amountOut(rest, r0, r1);
            r0 += rest;
            r1 -= out1;
            // token0 sellers share all token1 sold in plus what the reserves paid out.
            (b.num0, b.den0) = (uint128(c + out1), uint128(a));
            // token1 sellers share the token0 matched to them.
            (b.num1, b.den1) = (uint128(matched0), uint128(c));
        } else {
            matched0 = a;
            matched1 = (uint256(a) * r1) / r0;
            uint256 rest = c - matched1;
            uint256 out0 = _amountOut(rest, r1, r0);
            r1 += rest;
            r0 -= out0;
            (b.num1, b.den1) = (uint128(a + out0), uint128(c));
            (b.num0, b.den0) = (uint128(matched1), uint128(a));
        }
        if (b.den0 == 0) (b.num0, b.den0) = (0, 1);
        if (b.den1 == 0) (b.num1, b.den1) = (0, 1);

        reserve0 = uint64(r0);
        reserve1 = uint64(r1);
        b.total0 = a;
        b.total1 = c;
        b.state = BatchState.Settled;
        b.priceAfter = spotPrice();

        emit BatchSettled(id, a, c, uint64(matched0), uint64(matched1), reserve0, reserve1, b.priceAfter);
    }

    /// @dev Constant-product output with the fee taken from the input.
    function _amountOut(uint256 amountIn, uint256 rIn, uint256 rOut) private pure returns (uint256) {
        if (amountIn == 0) return 0;
        uint256 inWithFee = amountIn * (10_000 - FEE_BPS);
        return (inWithFee * rOut) / (rIn * 10_000 + inWithFee);
    }

    /// @dev amount * num / den under encryption, rounded down. 128-bit intermediate avoids overflow.
    function _scale(euint64 amount, uint128 num, uint128 den) private returns (euint64) {
        if (num == 0) return FHE.asEuint64(0);
        euint128 wide = FHE.mul(FHE.asEuint128(amount), num);
        return FHE.asEuint64(FHE.div(wide, den));
    }

    function _removeLive(uint64 ghostId) private {
        uint256 n = _liveGhosts.length;
        for (uint256 i = 0; i < n; i++) {
            if (_liveGhosts[i] == ghostId) {
                _liveGhosts[i] = _liveGhosts[n - 1];
                _liveGhosts.pop();
                liveGhostsOf[_ghosts[ghostId].trader] -= 1;
                return;
            }
        }
    }
}
