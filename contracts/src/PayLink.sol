// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice EIP-3009 (USDC-style) signed transfers. tUSD8 on Aevum implements this.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title PayLink
/// @notice Stablecoin payment links (invoices) on tUSD8, built on the Aevum starter kit's
///         Checkout plumbing. A merchant (or any creator) makes a link with a fixed price in
///         tUSD8 (6 decimals); a buyer pays it once, in full, before it expires, and the money
///         goes straight to the link's merchant. `LinkCreated` / `Paid` / `LinkCancelled`
///         events are the dashboard and receipt feed: read them with `getLogsChunked`
///         (Aevum allows at most 1,000 blocks per `eth_getLogs` call).
/// @dev Two ways to pay, same as Checkout:
///      1. `pay`: buyer approves this contract, then calls `pay` (two txs, buyer pays gas).
///      2. `payWithAuthorization`: buyer signs an EIP-3009 message off-chain and anyone
///         (backend, relayer, merchant) submits it. Buyer needs no native gas.
///      Fixes the starter kit's known Checkout limit: the contract itself knows the price,
///      so `pay(linkId, wrongAmount)` reverts with `WrongAmount` instead of marking the
///      link paid for dust. The signed nonce must equal `authorizationNonce(linkId)`,
///      binding the signature to one link. Unlike Checkout, the merchant is per-link,
///      not fixed at deploy time, so one contract serves many UMKM / freelancers.
contract PayLink {
    using SafeERC20 for IERC20;

    struct Link {
        address creator;
        address merchant;
        uint256 amount;
        uint64 expiresAt; // 0 = never expires
        uint64 createdAt;
        string title;
        bool cancelled;
    }

    struct Payment {
        address payer;
        uint64 paidAt;
        uint256 amount;
    }

    IERC20 public immutable token;

    mapping(bytes32 linkId => Link) private _links;
    mapping(bytes32 linkId => Payment) private _payments;
    uint256 private _linkNonce;

    event LinkCreated(
        bytes32 indexed linkId,
        address indexed creator,
        address indexed merchant,
        uint256 amount,
        uint64 expiresAt,
        string title
    );
    event Paid(bytes32 indexed linkId, address indexed payer, uint256 amount);
    event LinkCancelled(bytes32 indexed linkId, address indexed creator);

    error LinkNotFound(bytes32 linkId);
    error AlreadyPaid(bytes32 linkId);
    error LinkAlreadyCancelled(bytes32 linkId);
    error LinkExpired(bytes32 linkId);
    error WrongAmount(bytes32 linkId, uint256 got, uint256 expected);
    error ZeroAmount();
    error ZeroAddress();
    error InvalidExpiry();
    error NotCreatorOrMerchant(bytes32 linkId);

    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    /// @notice Create a payment link. Returns its unguessable `linkId` (share it as a URL).
    /// @param expiresAt Unix timestamp after which the link can no longer be paid, or 0.
    function createLink(address merchant_, uint256 amount, uint64 expiresAt, string calldata title)
        external
        returns (bytes32 linkId)
    {
        if (merchant_ == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (expiresAt != 0 && expiresAt <= block.timestamp) revert InvalidExpiry();
        linkId = keccak256(
            abi.encode(msg.sender, merchant_, amount, expiresAt, title, _linkNonce++, block.timestamp)
        );
        _links[linkId] = Link({
            creator: msg.sender,
            merchant: merchant_,
            amount: amount,
            expiresAt: expiresAt,
            createdAt: uint64(block.timestamp),
            title: title,
            cancelled: false
        });
        emit LinkCreated(linkId, msg.sender, merchant_, amount, expiresAt, title);
    }

    /// @notice Pay a link with tokens you have approved to this contract.
    function pay(bytes32 linkId, uint256 amount) external {
        Link storage link = _links[linkId];
        if (link.creator == address(0)) revert LinkNotFound(linkId);
        _checkPayable(linkId, link, amount);
        _record(linkId, msg.sender, amount);
        token.safeTransferFrom(msg.sender, link.merchant, amount);
    }

    /// @notice Pay a link with an EIP-3009 `ReceiveWithAuthorization` signed by `from`.
    /// @dev The signed nonce must be `authorizationNonce(linkId)`. That ties the signature to
    ///      this link, so a relayer can't reuse it to mark a different link as paid.
    ///      `to` in the signed message must be this contract.
    function payWithAuthorization(
        bytes32 linkId,
        address from,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        Link storage link = _links[linkId];
        if (link.creator == address(0)) revert LinkNotFound(linkId);
        _checkPayable(linkId, link, amount);
        bytes32 nonce = authorizationNonce(linkId);
        address merchant_ = link.merchant;
        _record(linkId, from, amount);
        IERC3009(address(token)).receiveWithAuthorization(
            from, address(this), amount, validAfter, validBefore, nonce, v, r, s
        );
        token.safeTransfer(merchant_, amount);
    }

    /// @notice Cancel a link before it is paid. Only its creator or its merchant may cancel.
    function cancel(bytes32 linkId) external {
        Link storage link = _links[linkId];
        if (link.creator == address(0)) revert LinkNotFound(linkId);
        if (msg.sender != link.creator && msg.sender != link.merchant) {
            revert NotCreatorOrMerchant(linkId);
        }
        if (_payments[linkId].payer != address(0)) revert AlreadyPaid(linkId);
        if (link.cancelled) revert LinkAlreadyCancelled(linkId);
        link.cancelled = true;
        emit LinkCancelled(linkId, msg.sender);
    }

    /// @notice The EIP-3009 nonce a buyer must sign to pay `linkId` through this contract.
    function authorizationNonce(bytes32 linkId) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), linkId));
    }

    function linkOf(bytes32 linkId) external view returns (Link memory) {
        return _links[linkId];
    }

    function paymentOf(bytes32 linkId) external view returns (Payment memory) {
        return _payments[linkId];
    }

    function isPaid(bytes32 linkId) external view returns (bool) {
        return _payments[linkId].payer != address(0);
    }

    function isCancelled(bytes32 linkId) external view returns (bool) {
        return _links[linkId].cancelled;
    }

    function isExpired(bytes32 linkId) external view returns (bool) {
        uint64 expiresAt = _links[linkId].expiresAt;
        return expiresAt != 0 && block.timestamp > expiresAt;
    }

    function linkCount() external view returns (uint256) {
        return _linkNonce;
    }

    function _checkPayable(bytes32 linkId, Link storage link, uint256 amount) private view {
        if (link.cancelled) revert LinkAlreadyCancelled(linkId);
        if (link.expiresAt != 0 && block.timestamp > link.expiresAt) revert LinkExpired(linkId);
        if (_payments[linkId].payer != address(0)) revert AlreadyPaid(linkId);
        if (amount != link.amount) revert WrongAmount(linkId, amount, link.amount);
    }

    function _record(bytes32 linkId, address payer, uint256 amount) private {
        _payments[linkId] = Payment({payer: payer, paidAt: uint64(block.timestamp), amount: amount});
        emit Paid(linkId, payer, amount);
    }
}
