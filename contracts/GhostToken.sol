// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title GhostToken
/// @notice A minimal confidential token for the Ghost Swap testnet demo. Balances and transfer amounts are
///         encrypted with FHE. The interface follows the ERC-7984 naming (confidentialBalanceOf,
///         confidentialTransfer, confidentialTransferFrom, setOperator, isOperator).
/// @dev A transfer that exceeds the sender's balance does not revert, because reverting would leak the balance.
///      It moves zero instead. The amount actually moved is returned as an encrypted value.
///      Anyone can claim test tokens from the faucet once per cooldown period.
contract GhostToken is ZamaMultiChainConfig {
    string public name;
    string public symbol;
    uint8 public constant decimals = 6;

    /// @notice Test tokens handed out per faucet claim.
    uint64 public immutable faucetAmount;
    uint256 public constant FAUCET_COOLDOWN = 1 hours;

    /// @notice The only address that can mint arbitrary plaintext amounts (used once to seed the pool).
    address public immutable minter;

    /// @notice Total minted so far. Mints are public, so this leaks nothing about individual balances.
    uint256 public totalMinted;

    mapping(address holder => euint64) private _balances;
    mapping(address holder => mapping(address spender => uint48 until)) private _operators;
    mapping(address account => uint256) public lastFaucet;

    event ConfidentialTransfer(address indexed from, address indexed to, euint64 indexed amount);
    event OperatorSet(address indexed holder, address indexed operator, uint48 until);
    event Minted(address indexed to, uint64 amount);

    error NotMinter();
    error FaucetCooldown(uint256 availableAt);
    error NotOperator(address holder, address spender);
    error HandleNotAllowed();
    error ZeroAddress();
    error NoFaucet();

    constructor(string memory name_, string memory symbol_, uint64 faucetAmount_) {
        name = name_;
        symbol = symbol_;
        faucetAmount = faucetAmount_;
        minter = msg.sender;
    }

    // ---------------------------------------------------------------- views

    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    function isOperator(address holder, address spender) public view returns (bool) {
        return holder == spender || block.timestamp <= _operators[holder][spender];
    }

    // ---------------------------------------------------------------- minting

    /// @notice Claim free test tokens. Testnet only. Tokens created with a zero faucet amount have no faucet.
    function faucet() external {
        if (faucetAmount == 0) revert NoFaucet();
        uint256 next = lastFaucet[msg.sender] + FAUCET_COOLDOWN;
        if (lastFaucet[msg.sender] != 0 && block.timestamp < next) revert FaucetCooldown(next);
        lastFaucet[msg.sender] = block.timestamp;
        _mint(msg.sender, faucetAmount);
    }

    /// @notice Mint a public amount. Used by the deployer to seed pool liquidity.
    function mint(address to, uint64 amount) external {
        if (msg.sender != minter) revert NotMinter();
        _mint(to, amount);
    }

    // ---------------------------------------------------------------- operators

    /// @notice Let `operator` move your tokens until `until` (a unix timestamp). Set 0 to revoke.
    function setOperator(address operator, uint48 until) external {
        _operators[msg.sender][operator] = until;
        emit OperatorSet(msg.sender, operator, until);
    }

    // ---------------------------------------------------------------- transfers

    function confidentialTransfer(
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external returns (euint64) {
        return _transfer(msg.sender, to, FHE.fromExternal(encryptedAmount, inputProof));
    }

    function confidentialTransfer(address to, euint64 amount) external returns (euint64) {
        if (!FHE.isSenderAllowed(amount)) revert HandleNotAllowed();
        return _transfer(msg.sender, to, amount);
    }

    function confidentialTransferFrom(
        address from,
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external returns (euint64) {
        if (!isOperator(from, msg.sender)) revert NotOperator(from, msg.sender);
        return _transfer(from, to, FHE.fromExternal(encryptedAmount, inputProof));
    }

    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64) {
        if (!isOperator(from, msg.sender)) revert NotOperator(from, msg.sender);
        if (!FHE.isSenderAllowed(amount)) revert HandleNotAllowed();
        return _transfer(from, to, amount);
    }

    // ---------------------------------------------------------------- internals

    function _mint(address to, uint64 amount) private {
        if (to == address(0)) revert ZeroAddress();
        totalMinted += amount;
        euint64 newBalance = FHE.add(_balances[to], amount);
        _balances[to] = newBalance;
        FHE.allowThis(newBalance);
        FHE.allow(newBalance, to);
        emit Minted(to, amount);
    }

    /// @dev Moves `amount` if `from` can afford it, otherwise moves 0. Returns the amount actually moved.
    function _transfer(address from, address to, euint64 amount) private returns (euint64 moved) {
        if (to == address(0)) revert ZeroAddress();

        euint64 fromBalance = _balances[from];
        ebool canPay = FHE.le(amount, fromBalance);
        moved = FHE.select(canPay, amount, FHE.asEuint64(0));

        euint64 newFrom = FHE.sub(fromBalance, moved);
        _balances[from] = newFrom;
        FHE.allowThis(newFrom);
        FHE.allow(newFrom, from);

        euint64 newTo = FHE.add(_balances[to], moved);
        _balances[to] = newTo;
        FHE.allowThis(newTo);
        FHE.allow(newTo, to);

        // Sender, recipient and the calling contract may read the amount that actually moved.
        FHE.allowThis(moved);
        FHE.allow(moved, from);
        FHE.allow(moved, to);
        if (msg.sender != from && msg.sender != to) FHE.allow(moved, msg.sender);

        emit ConfidentialTransfer(from, to, moved);
    }
}
