// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title GhostBNB
/// @notice Confidential wrapped BNB (gBNB-W): native BNB held 1:1 by this contract, with balances and transfers
///         encrypted with FHE. It is what Ghost Raise contributions are paid in.
///
///         Wrapping is public (msg.value is visible), but it is one shared pool: a deposit says nothing about which
///         raise, if any, the money goes to, or how much. Moving it into a raise is an encrypted transfer.
///         Unwrapping is a two-step public decryption: request an amount, then finish with the KMS proof that the
///         request was covered by your encrypted balance.
///
///         The token interface matches GhostToken (ERC-7984 naming), so contracts written for one work with the
///         other.
/// @dev One unit is 10^12 wei, so balances fit in 64 bits with 6 decimals like the other Ghost tokens.
contract GhostBNB is ZamaMultiChainConfig {
    string public constant name = "Ghost Wrapped BNB";
    string public constant symbol = "gwBNB";
    uint8 public constant decimals = 6;
    /// @notice Wei per unit.
    uint256 public constant UNIT = 1e12;

    mapping(address holder => euint64) private _balances;
    mapping(address holder => mapping(address spender => uint48 until)) private _operators;

    struct Withdrawal {
        address to;
        uint64 amount;
        ebool ok; // whether the balance covered `amount`; publicly decryptable
        bool done;
    }

    Withdrawal[] private _withdrawals;
    mapping(address => uint256[]) private _withdrawalIds;

    /// @notice Total units in circulation. Equals the BNB held here, divided by UNIT.
    uint256 public totalSupply;

    event ConfidentialTransfer(address indexed from, address indexed to, euint64 indexed amount);
    event OperatorSet(address indexed holder, address indexed operator, uint48 until);
    event Deposited(address indexed to, uint64 amount);
    event WithdrawRequested(uint256 indexed id, address indexed to, uint64 amount, bytes32 okHandle);
    event Withdrawn(uint256 indexed id, address indexed to, uint64 amount, bool ok);
    event WithdrawCancelled(uint256 indexed id);

    error BadAmount();
    error NotOperator(address holder, address spender);
    error HandleNotAllowed();
    error ZeroAddress();
    error UnknownWithdrawal();
    error AlreadyDone();
    error NotRequester();
    error SendFailed();

    // ---------------------------------------------------------------- views

    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    function isOperator(address holder, address spender) public view returns (bool) {
        return holder == spender || block.timestamp <= _operators[holder][spender];
    }

    function getWithdrawal(uint256 id) external view returns (Withdrawal memory) {
        if (id >= _withdrawals.length) revert UnknownWithdrawal();
        return _withdrawals[id];
    }

    /// @notice Withdrawal ids of `who`, oldest first, so a wallet can finish a pending one later.
    function withdrawalIdsOf(address who) external view returns (uint256[] memory) {
        return _withdrawalIds[who];
    }

    function withdrawalCount() external view returns (uint256) {
        return _withdrawals.length;
    }

    // ---------------------------------------------------------------- wrap / unwrap

    /// @notice Wrap BNB. msg.value must be a whole number of units (10^12 wei).
    function deposit() public payable {
        depositFor(msg.sender);
    }

    function depositFor(address to) public payable {
        if (to == address(0)) revert ZeroAddress();
        if (msg.value == 0 || msg.value % UNIT != 0 || msg.value / UNIT > type(uint64).max) revert BadAmount();
        uint64 amount = uint64(msg.value / UNIT);
        totalSupply += amount;
        euint64 next = FHE.add(_balances[to], amount);
        _balances[to] = next;
        FHE.allowThis(next);
        FHE.allow(next, to);
        emit Deposited(to, amount);
    }

    /// @notice Start unwrapping `amount` units to the caller. The amount is taken from your encrypted balance if it
    ///         covers it, otherwise nothing is taken. Finish with `finishWithdraw` once the result is decrypted.
    function requestWithdraw(uint64 amount) external returns (uint256 id) {
        if (amount == 0) revert BadAmount();
        euint64 bal = _balances[msg.sender];
        ebool ok = FHE.le(FHE.asEuint64(amount), bal);
        euint64 next = FHE.sub(bal, FHE.select(ok, FHE.asEuint64(amount), FHE.asEuint64(0)));
        _balances[msg.sender] = next;
        FHE.allowThis(next);
        FHE.allow(next, msg.sender);

        FHE.allowThis(ok);
        FHE.makePubliclyDecryptable(ok);
        id = _withdrawals.length;
        _withdrawals.push(Withdrawal({to: msg.sender, amount: amount, ok: ok, done: false}));
        _withdrawalIds[msg.sender].push(id);
        emit WithdrawRequested(id, msg.sender, amount, FHE.toBytes32(ok));
    }

    /// @notice Pay out a withdrawal with the decrypted result and its KMS proof. Anyone can call this; the BNB
    ///         always goes to the requester, and only if their balance covered the request.
    function finishWithdraw(uint256 id, bytes calldata abiEncodedOk, bytes calldata decryptionProof) external {
        if (id >= _withdrawals.length) revert UnknownWithdrawal();
        Withdrawal storage w = _withdrawals[id];
        if (w.done) revert AlreadyDone();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(w.ok);
        FHE.checkSignatures(handles, abiEncodedOk, decryptionProof);
        bool ok = abi.decode(abiEncodedOk, (bool));
        w.done = true;
        emit Withdrawn(id, w.to, w.amount, ok);
        if (ok) {
            totalSupply -= w.amount;
            (bool sent, ) = w.to.call{value: uint256(w.amount) * UNIT}("");
            if (!sent) revert SendFailed();
        }
    }

    /// @notice Give back the units a pending withdrawal took, without decrypting anything. Requester only.
    function cancelWithdraw(uint256 id) external {
        if (id >= _withdrawals.length) revert UnknownWithdrawal();
        Withdrawal storage w = _withdrawals[id];
        if (w.done) revert AlreadyDone();
        if (msg.sender != w.to) revert NotRequester();
        w.done = true;
        euint64 back = FHE.select(w.ok, FHE.asEuint64(w.amount), FHE.asEuint64(0));
        euint64 next = FHE.add(_balances[w.to], back);
        _balances[w.to] = next;
        FHE.allowThis(next);
        FHE.allow(next, w.to);
        emit WithdrawCancelled(id);
    }

    // ---------------------------------------------------------------- operators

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

        FHE.allowThis(moved);
        FHE.allow(moved, from);
        FHE.allow(moved, to);
        if (msg.sender != from && msg.sender != to) FHE.allow(moved, msg.sender);

        emit ConfidentialTransfer(from, to, moved);
    }
}
