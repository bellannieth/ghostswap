// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LauncherFactoryBase} from "./flap/LauncherFactoryBase.sol";
import {LauncherDataSchema, FieldDescriptor} from "./flap/IVaultSchemas.sol";
import {GhostBNB} from "./GhostBNB.sol";
import {GhostRaise, RaiseConfig} from "./GhostRaise.sol";
import {GhostRaiseVenue} from "./GhostRaiseVenue.sol";

/// @title GhostRaiseFactory
/// @notice Flap Pool Launch Launcher factory for Ghost Raise. Creators never call it directly:
///
///           Portal.newLauncher{value: SALT_LOCK_FEE}(factory, abi.encode(RaiseConfig))
///             -> factory.newLauncher(creator, data)            (Portal only)
///             -> CREATE GhostRaise{value: fee}(hub, gbnb, venue, creator, config)   (locks the salt itself)
///
///         Launchers are immutable (no beacon), so `upgradeVaultImplementation` always reverts. Flap must enable this
///         factory on the Portal (`setLauncherFactoryMultiplier`) before its Launchers can launch while creation is
///         paused.
///
///         GhostRaise's creation code is too large to sit inside this factory's code (24 KB limit), so the constructor
///         stores it as the code of two data contracts, `raiseCode`, and `_newLauncher` copies it from there.
contract GhostRaiseFactory is LauncherFactoryBase {
    address public immutable hub;
    address public immutable guardian;
    GhostBNB public immutable gbnb;
    /// @notice Data contracts whose code is 0x00 followed by a piece of GhostRaise's creation code, in order.
    address[] public raiseCode;
    GhostRaiseVenue public immutable venue;
    /// @notice Every raise this factory created, oldest first.
    address[] public raises;

    event GhostRaiseCreated(address indexed launcher, address indexed creator, bytes32 salt);

    error ZeroAddress();
    error ImmutableLaunchers();
    error DeployFailed();

    constructor(address hub_, address guardian_, GhostBNB gbnb_, GhostRaiseVenue venue_) {
        if (hub_ == address(0) || guardian_ == address(0) || address(gbnb_) == address(0)) revert ZeroAddress();
        hub = hub_;
        guardian = guardian_;
        gbnb = gbnb_;
        venue = venue_;
        bytes memory all = type(GhostRaise).creationCode;
        uint256 half = all.length / 2;
        raiseCode.push(_store(all, 0, half));
        raiseCode.push(_store(all, half, all.length));
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _getGuardian() internal view override returns (address) {
        return guardian;
    }

    /// @notice Create a raise without Flap's Portal, for while Flap has not enabled this factory. Such a raise works
    ///         the same way but can only launch on the Ghost Swap fallback. Send no value.
    function createRaise(bytes calldata data) external returns (address launcher) {
        launcher = _create(msg.sender, data);
    }

    function _newLauncher(address creator, bytes calldata data) internal override returns (address launcher) {
        if (msg.value == 0) revert DeployFailed(); // through the Portal, the salt-lock fee is required
        launcher = _create(creator, data);
    }

    function _create(address creator, bytes calldata data) private returns (address launcher) {
        RaiseConfig memory c = abi.decode(data, (RaiseConfig));
        bytes memory args = abi.encode(hub, gbnb, venue, creator, c);
        address a = raiseCode[0];
        address b = raiseCode[1];
        uint256 na = a.code.length - 1;
        uint256 nb = b.code.length - 1;
        bytes memory init = new bytes(na + nb + args.length);
        assembly ("memory-safe") {
            extcodecopy(a, add(init, 32), 1, na)
            extcodecopy(b, add(add(init, 32), na), 1, nb)
        }
        assembly ("memory-safe") {
            mcopy(add(add(init, 32), add(na, nb)), add(args, 32), mload(args))
        }
        uint256 value = msg.value;
        assembly ("memory-safe") {
            launcher := create(value, add(init, 32), mload(init))
            if iszero(launcher) {
                // pass on GhostRaise's own error (BadParams, ...)
                returndatacopy(0, 0, returndatasize())
                revert(0, returndatasize())
            }
        }
        raises.push(launcher);
        emit GhostRaiseCreated(launcher, creator, c.salt);
    }

    /// @dev Deploys a contract whose code is 0x00 followed by `all[from:to]`.
    function _store(bytes memory all, uint256 from, uint256 to) private returns (address code) {
        uint256 len = to - from + 1; // code length, with the leading 0x00
        bytes memory init = new bytes(len + 10);
        // PUSH2 len, DUP1, PUSH1 10, RETURNDATASIZE, CODECOPY, RETURNDATASIZE, RETURN: returns the rest as code.
        bytes11 head = bytes11(abi.encodePacked(hex"61", uint16(len), hex"80600a3d393df300"));
        assembly ("memory-safe") {
            let p := add(init, 32)
            mstore(p, head)
            mcopy(add(p, 11), add(add(all, 32), from), sub(len, 1))
            code := create(0, p, mload(init))
        }
        if (code == address(0)) revert DeployFailed();
    }

    function raiseCount() external view returns (uint256) {
        return raises.length;
    }

    function upgradeVaultImplementation(address) external view override onlyGuardian {
        revert ImmutableLaunchers();
    }

    function launcherDataSchema() external pure override returns (LauncherDataSchema memory schema) {
        schema.description = "Ghost Raise: contributions are encrypted with Zama FHE and only the total is revealed at close. The whole raise seeds the pool; contributors claim their share of the rest of the supply.";
        FieldDescriptor[] memory f = new FieldDescriptor[](9);
        f[0] = FieldDescriptor({name: "name", fieldType: "string", description: "Token name", decimals: 0});
        f[1] = FieldDescriptor({name: "symbol", fieldType: "string", description: "Token symbol", decimals: 0});
        f[2] = FieldDescriptor({name: "meta", fieldType: "metadata", description: "Token metadata", decimals: 0});
        f[3] = FieldDescriptor({
            name: "salt",
            fieldType: "bytes32",
            description: "CREATE2 salt; the token address must end in 0x7777",
            decimals: 0
        });
        f[4] = FieldDescriptor({name: "softCap", fieldType: "uint64", description: "Minimum raise (BNB)", decimals: 6});
        f[5] = FieldDescriptor({name: "walletCap", fieldType: "uint64", description: "Cap per wallet (BNB)", decimals: 6});
        f[6] = FieldDescriptor({name: "duration", fieldType: "uint64", description: "Raise length in seconds", decimals: 0});
        f[7] = FieldDescriptor({name: "poolBps", fieldType: "uint16", description: "Supply in the pool (bps)", decimals: 0});
        f[8] = FieldDescriptor({name: "creatorBps", fieldType: "uint16", description: "Supply to the creator (bps)", decimals: 0});
        schema.fields = f;
    }
}
