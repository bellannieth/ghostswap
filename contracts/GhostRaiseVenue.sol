// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GhostToken} from "./GhostToken.sol";
import {GhostPool} from "./GhostPool.sol";
import {GhostPoolFactory} from "./GhostPoolFactory.sol";
import {IPortalTypes} from "./flap/IPortal.sol";
import {LaunchExtensionHelper} from "./flap/LaunchExtensionHelper.sol";

/// @title GhostRaiseVenue
/// @notice Ghost Raise's fallback market. When Flap will not launch a raise's token, the raise calls this once to
///         create a confidential GhostToken and a Ghost Swap pool (token / gwBNB) owned by the raise, so the token
///         still trades, in sealed batches, from the moment the raise ends.
///         It also holds GhostRaise's pure helpers (Flap launch parameters, the Flap description, name checks).
/// @dev It lives in its own contract because GhostRaise has no room left for this code. It holds
///      nothing and has no owner: the caller receives every token it mints and owns the pool it opens, so anyone may
///      call it, the same way anyone may deploy a GhostToken.
contract GhostRaiseVenue {
    GhostPoolFactory public immutable poolFactory;

    event VenueOpened(address indexed raise, address token, address pool);

    constructor(GhostPoolFactory poolFactory_) {
        poolFactory = poolFactory_;
    }

    /// @notice Create the token, mint `poolTokens` into a new pool and `callerTokens` to the caller, and open the
    ///         pool with the caller as owner. The caller then seeds the quote side and calls `pool.initialize`.
    function open(
        string calldata name,
        string calldata symbol,
        GhostToken quote,
        uint64 poolTokens,
        uint64 callerTokens,
        uint64 batchSeconds
    ) external returns (GhostToken token, GhostPool pool) {
        token = new GhostToken(name, symbol, 0);
        pool = poolFactory.create(token, quote, batchSeconds, msg.sender);
        token.mint(address(pool), poolTokens);
        if (callerTokens > 0) token.mint(msg.sender, callerTokens);
        emit VenueOpened(msg.sender, address(token), address(pool));
    }

    // ------------------------------------------------------------------ pure helpers for GhostRaise

    /// @notice Printable ASCII without quotes or backslashes, 1 to `max` bytes, so the description needs no escaping.
    function safeText(string calldata s, uint256 max) external pure returns (bool) {
        bytes calldata b = bytes(s);
        if (b.length == 0 || b.length > max) return false;
        for (uint256 i = 0; i < b.length; i++) {
            bytes1 ch = b[i];
            if (ch < 0x20 || ch > 0x7e || ch == '"' || ch == "\\") return false;
        }
        return true;
    }

    /// @notice The Flap launch: 1% buy and sell tax, all of it added back to the pool's liquidity; the real creator
    ///         is named through Flap's creator extension.
    function flapParams(
        string calldata name,
        string calldata symbol,
        string calldata meta,
        bytes32 salt,
        uint256 totalSupply,
        uint256 poolQuote,
        uint256 poolToken,
        address creator
    ) external pure returns (IPortalTypes.CreateTaxTokenParams memory p) {
        p.name = name;
        p.symbol = symbol;
        p.meta = meta;
        p.totalSupply = totalSupply;
        p.salt = salt;
        p.quoteToken = address(0); // native BNB
        p.poolQuote = poolQuote;
        p.poolToken = poolToken;
        p.buyTaxRate = 100;
        p.sellTaxRate = 100;
        p.taxDuration = 30 days;
        p.antiFarmerDuration = 1 days;
        p.feeConfigs = new IPortalTypes.FeeConfig[](1);
        p.feeConfigs[0] = IPortalTypes.FeeConfig({feeType: IPortalTypes.FeeSlotType.LP_BPS, bps: 10000, configData: ""});
        p.exemptAddrs = new address[](0);
        (p.extensionID, p.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
    }

    /// @notice Flap's v1 Launcher description JSON. Name and symbol were checked with `safeText` at creation.
    function describe(
        string calldata name,
        string calldata symbol,
        uint64 softCap,
        uint16 poolBps
    ) external pure returns (string memory) {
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
                unicode'"summaryZh":"出资金额经 Zama FHE 加密，结束时只公开总额。全部募集的 BNB 注入流动性池。",',
                '"summaryEn":"Contributions are encrypted with Zama FHE; only the total is revealed at close. The whole raise seeds the pool."}'
            );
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
