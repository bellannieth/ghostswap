// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPortalTypes} from "../flap/IPortal.sol";
import {Distribution, DistributionTarget} from "../flap/Distribution.sol";
import {IStrategy} from "../flap/IStrategy.sol";
import {ILauncherFactory, LauncherRecord} from "../flap/ILauncher.sol";

/// @notice Plain ERC-20 standing in for Flap's tax token in local tests.
contract MockFlapToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory n, string memory s, uint256 supply, address to) {
        name = n;
        symbol = s;
        totalSupply = supply;
        balanceOf[to] = supply;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @notice A local stand-in for Flap's Pool Launch Portal. It enforces the rules Ghost Raise depends on (factory
///         enablement, salt lock by the Launcher, exact native value, one launch per Launcher, the distribution
///         callback pulling its full allowance, a creation floor) and keeps the pool's BNB itself.
contract MockFlapPortal {
    uint256 public constant SALT_LOCK_FEE = 0.01 ether;

    mapping(address => bool) public factoryEnabled;
    mapping(address => address) public launcherFactory;
    mapping(bytes32 => address) public saltLocker;
    mapping(address => bool) public launched;
    /// @notice Smallest poolQuote this mock accepts (stands in for Flap's USD creation floor).
    uint256 public minPoolQuote;

    struct Launch {
        address token;
        uint256 poolQuote;
        uint256 poolToken;
        address creator;
    }

    mapping(address launcher => Launch) public launches;

    error LauncherFactoryNotEnabled();
    error FlapSaltLockedByAnotherUser(bytes32 salt, address locker);
    error IncorrectNativeValue(uint256 sent, uint256 required);
    error LauncherAlreadyLaunched(address launcher);
    error LaunchLiquidityTooLow();
    error BadDistribution();

    function setLauncherFactoryMultiplier(address factory, uint16, bool enabled) external {
        factoryEnabled[factory] = enabled;
    }

    function getLauncher(address launcher) external view returns (LauncherRecord memory) {
        return LauncherRecord(launcherFactory[launcher]);
    }

    function launcherFactoryMultiplier(address factory) external view returns (bool enabled, uint16 multiplierBps) {
        return (factoryEnabled[factory], 10000);
    }

    function setMinPoolQuote(uint256 v) external {
        minPoolQuote = v;
    }

    function lockSalt(bytes32 salt, uint8) external payable {
        if (msg.value != SALT_LOCK_FEE) revert IncorrectNativeValue(msg.value, SALT_LOCK_FEE);
        if (saltLocker[salt] != address(0)) revert FlapSaltLockedByAnotherUser(salt, saltLocker[salt]);
        saltLocker[salt] = msg.sender;
    }

    function newLauncher(address factory, bytes calldata data) external payable returns (address launcher) {
        if (!factoryEnabled[factory]) revert LauncherFactoryNotEnabled();
        launcher = ILauncherFactory(factory).newLauncher{value: msg.value}(msg.sender, data);
        launcherFactory[launcher] = factory;
    }

    function launchTaxTokenV2(
        IPortalTypes.CreateTaxTokenParams calldata p,
        Distribution calldata d,
        IPortalTypes.CreatorBuyParams calldata
    ) external payable returns (address token, address pool) {
        if (!factoryEnabled[launcherFactory[msg.sender]]) revert LauncherFactoryNotEnabled();
        if (saltLocker[p.salt] != msg.sender) revert FlapSaltLockedByAnotherUser(p.salt, saltLocker[p.salt]);
        if (launched[msg.sender]) revert LauncherAlreadyLaunched(msg.sender);
        if (msg.value != p.poolQuote) revert IncorrectNativeValue(msg.value, p.poolQuote);
        if (p.poolQuote < minPoolQuote) revert LaunchLiquidityTooLow();
        if (d.target != DistributionTarget.EXPLICIT || p.poolToken + d.amount != p.totalSupply) revert BadDistribution();
        launched[msg.sender] = true;

        MockFlapToken t = new MockFlapToken(p.name, p.symbol, p.totalSupply, address(this));
        t.approve(d.strategy, d.amount);
        IStrategy(d.strategy).initializeDistribution(address(t), d.amount, d.configData, p.salt);
        if (t.allowance(address(this), d.strategy) != 0) revert BadDistribution();

        (, bytes memory c) = (p.extensionID, p.extensionData);
        launches[msg.sender] = Launch(address(t), p.poolQuote, p.poolToken, abi.decode(c, (address)));
        return (address(t), address(this));
    }
}
