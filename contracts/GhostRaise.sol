// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, euint128, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {GhostBNB} from "./GhostBNB.sol";
import {IPortal, IPortalTypes} from "./flap/IPortal.sol";
import {Distribution, DistributionTarget} from "./flap/Distribution.sol";
import {IStrategy} from "./flap/IStrategy.sol";
import {ILauncherDescription} from "./flap/ILauncher.sol";
import {LaunchExtensionHelper} from "./flap/LaunchExtensionHelper.sol";

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// @notice What a creator passes to `Portal.newLauncher(GhostRaiseFactory, abi.encode(RaiseConfig))`.
/// @param salt       CREATE2 salt for the token; the Flap token address must end in 0x7777 (mined off-chain).
/// @param softCap    Minimum total raise, in GhostBNB units (10^12 wei). Below it, everyone is refunded.
/// @param walletCap  Maximum counted contribution per wallet, in units. Excess is refunded at once, encrypted.
/// @param duration   Seconds the raise stays open.
/// @param poolBps    Share of the supply that goes into the Flap pool next to the whole raise.
/// @param creatorBps Share of the supply paid to the creator at launch (public). The rest goes to contributors.
struct RaiseConfig {
    string name;
    string symbol;
    string meta;
    bytes32 salt;
    uint64 softCap;
    uint64 walletCap;
    uint64 duration;
    uint16 poolBps;
    uint16 creatorBps;
}

/// @title GhostRaise
/// @notice A Flap Pool Launch "Launcher" with sealed contributions. One contract per raise, created through
///         Flap's Portal by `GhostRaiseFactory`.
///
///         The sealed part is Ghost Launch's mechanism, applied to a liquidity raise:
///         - Contributors move ENCRYPTED amounts of GhostBNB (confidential wrapped BNB) into the raise. Nobody sees
///           how much anyone put in. Each wallet's total is capped under encryption; excess is refunded at once.
///         - At the deadline only the TOTAL is decrypted, with a KMS proof this contract checks. With fewer than
///           MIN_CONTRIBUTORS wallets nothing is decrypted and everyone is refunded.
///         - Below the soft cap, everyone is refunded in encrypted GhostBNB.
///
///         The hand-off to Flap: on success the raise unwraps exactly the total into BNB and calls
///         `Portal.launchTaxTokenV2`. The whole raise and `poolBps` of the supply seed the token's pool (LP burned by
///         Flap); the creator gets `creatorBps`; the rest stays here and each contributor's share,
///         contribution * reserve / total, is computed and kept ENCRYPTED. Contributors take tokens out in amounts
///         they choose (`requestClaim` / `finishClaim`), so the exact allocation never has to be revealed at once.
///
///         If the launch cannot run (Flap has not enabled the factory, or the pool is below Flap's creation floor),
///         anyone can `abandon` the raise after LAUNCH_WINDOW and everyone is refunded.
///
/// @dev Privacy limits, stated plainly: who contributed is public, how many wallets is public, the total is public
///      at close, and every unwrap or token claim is a public amount. The Flap token is a plain ERC-20.
contract GhostRaise is ZamaMultiChainConfig, IStrategy, ILauncherDescription {
    // ------------------------------------------------------------------ constants

    uint32 public constant MIN_CONTRIBUTORS = 3;
    uint32 public constant MAX_CONTRIBUTORS = 200;
    uint64 public constant MIN_DURATION = 1 minutes;
    uint64 public constant MAX_DURATION = 7 days;
    /// @notice Time after the total is known within which the Flap launch must happen, or the raise can be abandoned.
    uint64 public constant LAUNCH_WINDOW = 3 days;
    /// @notice Supply of the Flap token: 1,000,000,000 tokens (18 decimals).
    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 ether;
    /// @notice Token wei per allocation unit: allocations are tracked with 6 decimals so they fit in 64 bits.
    uint256 public constant TOKEN_UNIT = 1e12;
    uint16 public constant BUY_TAX_BPS = 100;
    uint16 public constant SELL_TAX_BPS = 100;

    // ------------------------------------------------------------------ config

    address public immutable hub;
    GhostBNB public immutable gbnb;
    address public immutable creator;
    uint64 public immutable softCap;
    uint64 public immutable walletCap;
    uint64 public immutable endsAt;
    uint16 public immutable poolBps;
    uint16 public immutable creatorBps;
    bytes32 public immutable launchSalt;
    string public name;
    string public symbol;
    string public meta;

    // ------------------------------------------------------------------ state

    enum State {
        Open, // taking contributions
        Closing, // total being decrypted
        Funded, // total known and over the soft cap; BNB being unwrapped for the launch
        Launched, // token live on Flap; contributors claim
        Failed // everyone refunded
    }

    State public state;
    uint32 public contributors;
    euint64 private _raised;
    uint64 public totalRaised; // public once finalized
    uint64 public fundedAt;
    uint256 public withdrawId; // GhostBNB withdrawal that funds the pool

    address public token;
    address public pool;
    uint64 public reserveUnits; // contributors' share of the supply, in TOKEN_UNITs

    mapping(address => euint64) private _contribution;
    mapping(address => bool) public hasContributed;
    mapping(address => bool) public refunded;
    address[] private _contributors;

    mapping(address => euint64) private _allocation;
    mapping(address => bool) public allocationSet;

    struct ClaimRequest {
        address to;
        uint64 amount;
        ebool ok;
        bool done;
    }

    ClaimRequest[] private _claims;
    mapping(address => uint256[]) private _claimIds;

    bool private _launching;
    bool private _distributed;

    // ------------------------------------------------------------------ events

    event Contributed(address indexed contributor);
    event RaiseClosed(bytes32 raisedHandle);
    event RaiseFunded(uint64 totalRaised, uint256 withdrawId);
    event RaiseLaunched(address indexed token, address indexed pool, uint256 poolQuote, uint256 poolToken);
    event RaiseFailed(uint64 totalRaised, uint32 contributors);
    event Refunded(address indexed contributor);
    event ClaimRequested(uint256 indexed id, address indexed to, uint64 amount, bytes32 okHandle);
    event ClaimPaid(uint256 indexed id, address indexed to, uint64 amount, bool ok);

    // ------------------------------------------------------------------ errors

    error BadParams();
    error WrongState();
    error Ended();
    error NotEnded(uint64 endsAt);
    error TooManyContributors();
    error NoContribution();
    error AlreadyRefunded();
    error NotHub();
    error UnauthorizedDistribution();
    error UnknownClaim();
    error AlreadyDone();
    error WindowOpen(uint256 until);
    error UnwrapFailed();
    error TransferFailed();

    constructor(address hub_, GhostBNB gbnb_, address creator_, RaiseConfig memory c) payable {
        if (
            hub_ == address(0) ||
            creator_ == address(0) ||
            !_safeText(c.name, 32) ||
            !_safeText(c.symbol, 10) ||
            bytes(c.meta).length > 128 ||
            c.salt == bytes32(0) ||
            c.softCap == 0 ||
            c.walletCap == 0 ||
            c.duration < MIN_DURATION ||
            c.duration > MAX_DURATION ||
            c.poolBps < 2000 ||
            c.poolBps > 9000 ||
            c.creatorBps > 1000 ||
            uint256(c.poolBps) + c.creatorBps >= 10000
        ) revert BadParams();

        hub = hub_;
        gbnb = gbnb_;
        creator = creator_;
        softCap = c.softCap;
        walletCap = c.walletCap;
        endsAt = uint64(block.timestamp) + c.duration;
        poolBps = c.poolBps;
        creatorBps = c.creatorBps;
        launchSalt = c.salt;
        name = c.name;
        symbol = c.symbol;
        meta = c.meta;

        _raised = FHE.asEuint64(0);
        FHE.allowThis(_raised);

        // Flap requires the Launcher itself to lock the salt; the factory forwards exactly the fee.
        if (msg.value != IPortal(hub_).SALT_LOCK_FEE()) revert BadParams();
        IPortal(hub_).lockSalt{value: msg.value}(c.salt, uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX));
    }

    receive() external payable {
        // Only GhostBNB pays this contract, when the pool's BNB is unwrapped.
        if (msg.sender != address(gbnb)) revert TransferFailed();
    }

    // ------------------------------------------------------------------ views

    function contributorsList() external view returns (address[] memory) {
        return _contributors;
    }

    /// @notice Encrypted contribution. Only the contributor (and this contract) can decrypt it.
    function contributionOf(address who) external view returns (euint64) {
        return _contribution[who];
    }

    /// @notice Encrypted tokens left to claim, in TOKEN_UNITs, once set by the first claim request.
    function allocationOf(address who) external view returns (euint64) {
        return _allocation[who];
    }

    function raisedHandle() external view returns (euint64) {
        return _raised;
    }

    function getClaim(uint256 id) external view returns (ClaimRequest memory) {
        if (id >= _claims.length) revert UnknownClaim();
        return _claims[id];
    }

    /// @notice Claim request ids of `who`, oldest first, so a wallet can finish a pending request later.
    function claimIdsOf(address who) external view returns (uint256[] memory) {
        return _claimIds[who];
    }

    struct Summary {
        address creator;
        string name;
        string symbol;
        uint64 softCap;
        uint64 walletCap;
        uint64 endsAt;
        uint16 poolBps;
        uint16 creatorBps;
        State state;
        uint32 contributors;
        uint64 totalRaised;
        uint64 fundedAt;
        uint256 withdrawId;
        address token;
        euint64 raised;
    }

    /// @notice Everything a page needs about this raise in one call.
    function summary() external view returns (Summary memory) {
        return
            Summary({
                creator: creator,
                name: name,
                symbol: symbol,
                softCap: softCap,
                walletCap: walletCap,
                endsAt: endsAt,
                poolBps: poolBps,
                creatorBps: creatorBps,
                state: state,
                contributors: contributors,
                totalRaised: totalRaised,
                fundedAt: fundedAt,
                withdrawId: withdrawId,
                token: token,
                raised: _raised
            });
    }

    function poolToken() public view returns (uint256) {
        return (TOTAL_SUPPLY * poolBps) / 10000;
    }

    function creatorToken() public view returns (uint256) {
        return (TOTAL_SUPPLY * creatorBps) / 10000;
    }

    // ------------------------------------------------------------------ raise

    /// @notice Move an encrypted amount of GhostBNB into the raise. Contributions add up; the wallet total is capped
    ///         at walletCap and the excess comes straight back. More than your balance moves zero.
    /// @dev The raise must be an operator for the caller on GhostBNB (gbnb.setOperator).
    function contribute(externalEuint64 encAmount, bytes calldata inputProof) external {
        if (state != State.Open) revert WrongState();
        if (block.timestamp >= endsAt) revert Ended();

        if (!hasContributed[msg.sender]) {
            if (contributors >= MAX_CONTRIBUTORS) revert TooManyContributors();
            hasContributed[msg.sender] = true;
            contributors += 1;
            _contributors.push(msg.sender);
            FHE.allowThis(_contribution[msg.sender] = FHE.asEuint64(0));
        }

        euint64 amount = FHE.fromExternal(encAmount, inputProof);
        FHE.allowTransient(amount, address(gbnb));
        euint64 moved = gbnb.confidentialTransferFrom(msg.sender, address(this), amount);

        euint64 prev = _contribution[msg.sender];
        euint64 accepted = FHE.min(moved, FHE.sub(FHE.asEuint64(walletCap), prev));
        euint64 excess = FHE.sub(moved, accepted);
        // Always refund, even zero, so a capped contribution looks like any other.
        FHE.allowTransient(excess, address(gbnb));
        gbnb.confidentialTransfer(msg.sender, excess);

        euint64 next = FHE.add(prev, accepted);
        _contribution[msg.sender] = next;
        FHE.allowThis(next);
        FHE.allow(next, msg.sender);

        _raised = FHE.add(_raised, accepted);
        FHE.allowThis(_raised);

        emit Contributed(msg.sender);
    }

    /// @notice After the deadline: fail at once with too few contributors, else make only the total decryptable.
    function close() external {
        if (state != State.Open) revert WrongState();
        if (block.timestamp < endsAt) revert NotEnded(endsAt);
        if (contributors < MIN_CONTRIBUTORS) {
            state = State.Failed;
            emit RaiseFailed(0, contributors);
            return;
        }
        state = State.Closing;
        FHE.makePubliclyDecryptable(_raised);
        emit RaiseClosed(FHE.toBytes32(_raised));
    }

    /// @notice Settle the total with its KMS proof. Over the soft cap, start unwrapping exactly the total into BNB
    ///         for the pool; otherwise refund everyone.
    function finalize(bytes calldata abiEncodedTotal, bytes calldata decryptionProof) external {
        if (state != State.Closing) revert WrongState();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(_raised);
        FHE.checkSignatures(handles, abiEncodedTotal, decryptionProof);
        uint64 total = abi.decode(abiEncodedTotal, (uint64));
        totalRaised = total;

        if (total < softCap) {
            state = State.Failed;
            emit RaiseFailed(total, contributors);
            return;
        }
        state = State.Funded;
        fundedAt = uint64(block.timestamp);
        withdrawId = gbnb.requestWithdraw(total);
        emit RaiseFunded(total, withdrawId);
    }

    /// @notice Finish the unwrap with its KMS proof and launch the token on Flap in the same transaction.
    ///         Anyone can call this. If Flap refuses the launch, the whole call reverts and can be retried.
    function launch(bytes calldata abiEncodedOk, bytes calldata decryptionProof) external {
        if (state != State.Funded) revert WrongState();
        gbnb.finishWithdraw(withdrawId, abiEncodedOk, decryptionProof);
        uint256 poolQuote = uint256(totalRaised) * gbnb.UNIT();
        if (address(this).balance < poolQuote) revert UnwrapFailed();

        Distribution memory dist = Distribution({
            target: DistributionTarget.EXPLICIT,
            strategy: address(this),
            amount: uint128(TOTAL_SUPPLY - poolToken()),
            configData: ""
        });
        IPortalTypes.CreatorBuyParams memory noBuy;

        _launching = true;
        (address token_, address pool_) = IPortal(hub).launchTaxTokenV2{value: poolQuote}(_params(poolQuote), dist, noBuy);
        _launching = false;
        if (!_distributed) revert UnauthorizedDistribution();

        state = State.Launched;
        token = token_;
        pool = pool_;
        reserveUnits = uint64((TOTAL_SUPPLY - poolToken() - creatorToken()) / TOKEN_UNIT);
        if (creatorBps > 0 && !IERC20Min(token_).transfer(creator, creatorToken())) revert TransferFailed();
        emit RaiseLaunched(token_, pool_, poolQuote, poolToken());
    }

    /// @inheritdoc IStrategy
    /// @dev Portal callback during `launch`: pull the non-pool supply the Portal approved.
    function initializeDistribution(address token_, uint256 amount, bytes calldata, bytes32) external override {
        if (msg.sender != hub) revert NotHub();
        if (!_launching || _distributed || amount != TOTAL_SUPPLY - poolToken()) revert UnauthorizedDistribution();
        _distributed = true;
        uint256 before = IERC20Min(token_).balanceOf(address(this));
        if (!IERC20Min(token_).transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        if (IERC20Min(token_).balanceOf(address(this)) - before != amount) revert TransferFailed();
        emit FlapDistributionInitialized(token_, amount);
    }

    /// @notice If the launch has not happened LAUNCH_WINDOW after the total was known, refund everyone instead.
    ///         Anyone can call this. The pending unwrap is cancelled, so no proof is needed.
    function abandon() external {
        if (state != State.Funded) revert WrongState();
        uint256 until = uint256(fundedAt) + LAUNCH_WINDOW;
        if (block.timestamp <= until) revert WindowOpen(until);
        gbnb.cancelWithdraw(withdrawId);
        state = State.Failed;
        emit RaiseFailed(totalRaised, contributors);
    }

    /// @notice Return a contribution, encrypted, after a failed raise. Anyone can call it for anyone.
    function refund(address who) public {
        if (state != State.Failed) revert WrongState();
        if (!hasContributed[who]) revert NoContribution();
        if (refunded[who]) revert AlreadyRefunded();
        refunded[who] = true;
        euint64 c = _contribution[who];
        FHE.allowTransient(c, address(gbnb));
        gbnb.confidentialTransfer(who, c);
        emit Refunded(who);
    }

    function refundMany(address[] calldata who) external {
        for (uint256 i = 0; i < who.length; i++) refund(who[i]);
    }

    // ------------------------------------------------------------------ claims

    /// @notice Ask to take `amount` token units (10^12 token wei) of your encrypted allocation. Your allocation is
    ///         set on the first request. Finish with `finishClaim` once the check is decrypted.
    function requestClaim(uint64 amount) external returns (uint256 id) {
        if (state != State.Launched) revert WrongState();
        if (!hasContributed[msg.sender]) revert NoContribution();
        if (amount == 0) revert BadParams();
        _ensureAllocation(msg.sender);

        euint64 left = _allocation[msg.sender];
        ebool ok = FHE.le(FHE.asEuint64(amount), left);
        euint64 next = FHE.sub(left, FHE.select(ok, FHE.asEuint64(amount), FHE.asEuint64(0)));
        _allocation[msg.sender] = next;
        FHE.allowThis(next);
        FHE.allow(next, msg.sender);

        FHE.allowThis(ok);
        FHE.makePubliclyDecryptable(ok);
        id = _claims.length;
        _claims.push(ClaimRequest({to: msg.sender, amount: amount, ok: ok, done: false}));
        _claimIds[msg.sender].push(id);
        emit ClaimRequested(id, msg.sender, amount, FHE.toBytes32(ok));
    }

    /// @notice Pay a claim request with the decrypted check and its KMS proof. Anyone can call it.
    function finishClaim(uint256 id, bytes calldata abiEncodedOk, bytes calldata decryptionProof) external {
        if (id >= _claims.length) revert UnknownClaim();
        ClaimRequest storage r = _claims[id];
        if (r.done) revert AlreadyDone();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(r.ok);
        FHE.checkSignatures(handles, abiEncodedOk, decryptionProof);
        bool ok = abi.decode(abiEncodedOk, (bool));
        r.done = true;
        emit ClaimPaid(id, r.to, r.amount, ok);
        if (ok && !IERC20Min(token).transfer(r.to, uint256(r.amount) * TOKEN_UNIT)) revert TransferFailed();
    }

    /// @notice Set a contributor's encrypted allocation so they can read it before claiming. Anyone can call it.
    function revealAllocationTo(address who) external {
        if (state != State.Launched) revert WrongState();
        if (!hasContributed[who]) revert NoContribution();
        _ensureAllocation(who);
    }

    function _ensureAllocation(address who) private {
        if (allocationSet[who]) return;
        allocationSet[who] = true;
        // contribution * reserve / total, 128-bit intermediate, rounded down; dust stays here.
        euint128 wide = FHE.mul(FHE.asEuint128(_contribution[who]), uint128(reserveUnits));
        euint64 alloc = FHE.asEuint64(FHE.div(wide, uint128(totalRaised)));
        _allocation[who] = alloc;
        FHE.allowThis(alloc);
        FHE.allow(alloc, who);
    }

    // ------------------------------------------------------------------ Flap launch parameters

    function _params(uint256 poolQuote) private view returns (IPortalTypes.CreateTaxTokenParams memory p) {
        p.name = name;
        p.symbol = symbol;
        p.meta = meta;
        p.totalSupply = TOTAL_SUPPLY;
        p.salt = launchSalt;
        p.quoteToken = address(0); // native BNB
        p.dexId = 0;
        p.poolQuote = poolQuote;
        p.poolToken = poolToken();
        p.buyTaxRate = BUY_TAX_BPS;
        p.sellTaxRate = SELL_TAX_BPS;
        p.taxDuration = 30 days;
        p.antiFarmerDuration = 1 days;
        // The whole tax goes back into the pool's liquidity.
        p.feeConfigs = new IPortalTypes.FeeConfig[](1);
        p.feeConfigs[0] = IPortalTypes.FeeConfig({feeType: IPortalTypes.FeeSlotType.LP_BPS, bps: 10000, configData: ""});
        p.exemptAddrs = new address[](0);
        (p.extensionID, p.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
    }

    // ------------------------------------------------------------------ Flap description

    /// @inheritdoc ILauncherDescription
    function description() external view override returns (string memory) {
        string memory head = string.concat(
            '{"v":1,"name":"',
            name,
            '","symbol":"',
            symbol,
            '","quoteToken":"0x0000000000000000000000000000000000000000","targetRaise":"',
            _toString(uint256(softCap) * 1e12),
            '","poolTokenRatio":"',
            _toString(uint256(poolBps) * 1e14)
        );
        return
            string.concat(
                head,
                unicode'","titleZh":"幽灵募资：密封出资","titleEn":"Ghost Raise: sealed contributions",',
                unicode'"summaryZh":"出资金额加密，结束时只公开总额。全部 BNB 注入流动性池。",',
                '"summaryEn":"Encrypted contributions; only the total is revealed at close. The whole raise seeds the pool."}'
            );
    }

    /// @dev Printable ASCII without quotes or backslashes, so `description()` needs no escaping.
    function _safeText(string memory s, uint256 max) private pure returns (bool) {
        bytes memory b = bytes(s);
        if (b.length == 0 || b.length > max) return false;
        for (uint256 i = 0; i < b.length; i++) {
            bytes1 ch = b[i];
            if (ch < 0x20 || ch > 0x7e || ch == '"' || ch == "\\") return false;
        }
        return true;
    }

    function _toString(uint256 v) private pure returns (string memory) {
        if (v == 0) return "0";
        uint256 len;
        for (uint256 t = v; t != 0; t /= 10) len++;
        bytes memory out = new bytes(len);
        for (; v != 0; v /= 10) out[--len] = bytes1(uint8(48 + (v % 10)));
        return string(out);
    }
}
