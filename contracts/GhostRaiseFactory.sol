// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LauncherFactoryBase} from "./flap/LauncherFactoryBase.sol";
import {LauncherDataSchema, FieldDescriptor} from "./flap/IVaultSchemas.sol";
import {GhostBNB} from "./GhostBNB.sol";
import {GhostRaise, RaiseConfig} from "./GhostRaise.sol";

/// @notice Holds GhostRaise's creation code, so the factory stays under the 24 KB code size limit.
contract GhostRaiseDeployer {
    address public immutable factory = msg.sender;

    error NotFactory();

    function deploy(address hub, GhostBNB gbnb, address creator, RaiseConfig calldata c) external payable returns (address) {
        if (msg.sender != factory) revert NotFactory();
        return address(new GhostRaise{value: msg.value}(hub, gbnb, creator, c));
    }
}

/// @title GhostRaiseFactory
/// @notice Flap Pool Launch Launcher factory for Ghost Raise. Creators never call it directly:
///
///           Portal.newLauncher{value: SALT_LOCK_FEE}(factory, abi.encode(RaiseConfig))
///             -> factory.newLauncher(creator, data)            (Portal only)
///             -> deployer: new GhostRaise{value: fee}(hub, gbnb, creator, config)   (locks the salt itself)
///
///         Launchers are immutable (no beacon), so `upgradeVaultImplementation` always reverts. Flap must enable this
///         factory on the Portal (`setLauncherFactoryMultiplier`) before its Launchers can launch while creation is
///         paused.
contract GhostRaiseFactory is LauncherFactoryBase {
    address public immutable hub;
    address public immutable guardian;
    GhostBNB public immutable gbnb;
    GhostRaiseDeployer public immutable deployer;
    /// @notice Every raise this factory created, oldest first.
    address[] public raises;

    event GhostRaiseCreated(address indexed launcher, address indexed creator, bytes32 salt);

    error ZeroAddress();
    error ImmutableLaunchers();

    constructor(address hub_, address guardian_, GhostBNB gbnb_) {
        if (hub_ == address(0) || guardian_ == address(0) || address(gbnb_) == address(0)) revert ZeroAddress();
        hub = hub_;
        guardian = guardian_;
        gbnb = gbnb_;
        deployer = new GhostRaiseDeployer();
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _getGuardian() internal view override returns (address) {
        return guardian;
    }

    function _newLauncher(address creator, bytes calldata data) internal override returns (address launcher) {
        RaiseConfig memory c = abi.decode(data, (RaiseConfig));
        launcher = deployer.deploy{value: msg.value}(hub, gbnb, creator, c);
        raises.push(launcher);
        emit GhostRaiseCreated(launcher, creator, c.salt);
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
