// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GhostPool} from "./GhostPool.sol";
import {GhostToken} from "./GhostToken.sol";

/// @title GhostPoolFactory
/// @notice Deploys Ghost Swap pools. Ghost Launch uses it to open a sealed-batch market for every token that
///         launches successfully. It lives in its own contract because GhostLaunch and GhostPool together are
///         larger than the 24 KB contract size limit.
/// @dev Anyone can deploy a pool here. A pool trades nothing until its owner seeds and initializes it, and the
///      owner is whoever the caller names (Ghost Launch names itself).
contract GhostPoolFactory {
    event PoolCreated(address indexed pool, address indexed token0, address indexed token1, address owner);

    function create(
        GhostToken token0,
        GhostToken token1,
        uint64 batchSeconds,
        address owner
    ) external returns (GhostPool pool) {
        pool = new GhostPool(token0, token1, batchSeconds, owner);
        emit PoolCreated(address(pool), address(token0), address(token1), owner);
    }
}
