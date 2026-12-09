// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PayLink} from "../src/PayLink.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

contract PayLinkTest is Test {
    MockUSD8 token;
    PayLink paylink;
    address merchant = makeAddr("merchant");
    address creator = makeAddr("creator");
    address buyer;
    uint256 buyerKey;
    address relayer = makeAddr("relayer");

    uint256 constant PRICE = 5e6; // 5 tUSD8

    function setUp() public {
        (buyer, buyerKey) = makeAddrAndKey("buyer");
        token = new MockUSD8();
        paylink = new PayLink(IERC20(address(token)));
        token.mint(buyer, 100e6);
    }

    function _createLink() internal returns (bytes32) {
        return _createLinkWithExpiry(0);
    }

    function _createLinkWithExpiry(uint64 expiresAt) internal returns (bytes32) {
        vm.prank(creator);
        return paylink.createLink(merchant, PRICE, expiresAt, "Kopi susu gula aren");
    }

    function _sign(bytes32 linkId, uint256 value, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(paylink),
            value: value,
            validAfter: 0,
            validBefore: validBefore,
            nonce: paylink.authorizationNonce(linkId)
        });
        return Signing.signReceive(vm, buyerKey, token.DOMAIN_SEPARATOR(), a);
    }

    // ---------- createLink ----------

    function test_createLink_storesFieldsAndEmits() public {
        vm.prank(creator);
        bytes32 linkId = paylink.createLink(merchant, PRICE, 0, "Kopi susu gula aren");

        PayLink.Link memory link = paylink.linkOf(linkId);
        assertEq(link.creator, creator);
        assertEq(link.merchant, merchant);
        assertEq(link.amount, PRICE);
        assertEq(link.expiresAt, 0);
        assertEq(link.title, "Kopi susu gula aren");
        assertFalse(link.cancelled);
        assertEq(paylink.linkCount(), 1);
    }

    function test_createLink_rejectsZeroAmount() public {
        vm.prank(creator);
        vm.expectRevert(PayLink.ZeroAmount.selector);
        paylink.createLink(merchant, 0, 0, "gratis");
    }

    function test_createLink_rejectsZeroMerchant() public {
        vm.prank(creator);
        vm.expectRevert(PayLink.ZeroAddress.selector);
        paylink.createLink(address(0), PRICE, 0, "tanpa merchant");
    }

    function test_createLink_rejectsPastExpiry() public {
        vm.prank(creator);
        vm.expectRevert(PayLink.InvalidExpiry.selector);
        paylink.createLink(merchant, PRICE, uint64(block.timestamp), "sudah lewat");
    }

    // ---------- pay: correct amount ----------

    function test_pay_correctAmount_movesFundsAndRecords() public {
        bytes32 linkId = _createLink();

        vm.startPrank(buyer);
        token.approve(address(paylink), PRICE);
        vm.expectEmit(true, true, false, true, address(paylink));
        emit PayLink.Paid(linkId, buyer, PRICE);
        paylink.pay(linkId, PRICE);
        vm.stopPrank();

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(address(paylink)), 0);
        assertTrue(paylink.isPaid(linkId));
        PayLink.Payment memory p = paylink.paymentOf(linkId);
        assertEq(p.payer, buyer);
        assertEq(p.amount, PRICE);
        assertEq(p.paidAt, block.timestamp);
    }

    // ---------- pay: wrong amount ----------

    function test_pay_rejectsWrongAmount() public {
        bytes32 linkId = _createLink();

        vm.startPrank(buyer);
        token.approve(address(paylink), PRICE + 1);
        vm.expectRevert(
            abi.encodeWithSelector(PayLink.WrongAmount.selector, linkId, PRICE + 1, PRICE)
        );
        paylink.pay(linkId, PRICE + 1);
        vm.stopPrank();

        assertFalse(paylink.isPaid(linkId));
        assertEq(token.balanceOf(merchant), 0);
    }

    function test_pay_rejectsDustAmount() public {
        bytes32 linkId = _createLink();

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PayLink.WrongAmount.selector, linkId, 1, PRICE));
        paylink.pay(linkId, 1);

        assertFalse(paylink.isPaid(linkId));
    }

    // ---------- pay: second payment ----------

    function test_pay_rejectsSecondPayment() public {
        bytes32 linkId = _createLink();

        vm.startPrank(buyer);
        token.approve(address(paylink), 2 * PRICE);
        paylink.pay(linkId, PRICE);
        vm.expectRevert(abi.encodeWithSelector(PayLink.AlreadyPaid.selector, linkId));
        paylink.pay(linkId, PRICE);
        vm.stopPrank();

        assertEq(token.balanceOf(merchant), PRICE);
    }

    // ---------- pay: after expiry ----------

    function test_pay_rejectsAfterExpiry() public {
        bytes32 linkId = _createLinkWithExpiry(uint64(block.timestamp + 1 hours));
        vm.warp(block.timestamp + 2 hours);

        vm.startPrank(buyer);
        token.approve(address(paylink), PRICE);
        vm.expectRevert(abi.encodeWithSelector(PayLink.LinkExpired.selector, linkId));
        paylink.pay(linkId, PRICE);
        vm.stopPrank();

        assertFalse(paylink.isPaid(linkId));
        assertTrue(paylink.isExpired(linkId));
    }

    function test_pay_worksBeforeExpiry() public {
        bytes32 linkId = _createLinkWithExpiry(uint64(block.timestamp + 1 hours));
        vm.warp(block.timestamp + 30 minutes);

        vm.startPrank(buyer);
        token.approve(address(paylink), PRICE);
        paylink.pay(linkId, PRICE);
        vm.stopPrank();

        assertTrue(paylink.isPaid(linkId));
    }

    // ---------- cancel ----------

    function test_cancel_beforePaid_thenPayReverts() public {
        bytes32 linkId = _createLink();

        vm.prank(creator);
        vm.expectEmit(true, true, false, true, address(paylink));
        emit PayLink.LinkCancelled(linkId, creator);
        paylink.cancel(linkId);

        assertTrue(paylink.isCancelled(linkId));

        vm.startPrank(buyer);
        token.approve(address(paylink), PRICE);
        vm.expectRevert(abi.encodeWithSelector(PayLink.LinkAlreadyCancelled.selector, linkId));
        paylink.pay(linkId, PRICE);
        vm.stopPrank();
    }

    function test_cancel_byMerchant_works() public {
        bytes32 linkId = _createLink();
        vm.prank(merchant);
        paylink.cancel(linkId);
        assertTrue(paylink.isCancelled(linkId));
    }

    function test_cancel_byStranger_reverts() public {
        bytes32 linkId = _createLink();
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PayLink.NotCreatorOrMerchant.selector, linkId));
        paylink.cancel(linkId);
        assertFalse(paylink.isCancelled(linkId));
    }

    function test_cancel_afterPaid_reverts() public {
        bytes32 linkId = _createLink();
        vm.startPrank(buyer);
        token.approve(address(paylink), PRICE);
        paylink.pay(linkId, PRICE);
        vm.stopPrank();

        vm.prank(creator);
        vm.expectRevert(abi.encodeWithSelector(PayLink.AlreadyPaid.selector, linkId));
        paylink.cancel(linkId);
    }

    function test_pay_unknownLink_reverts() public {
        bytes32 unknown = keccak256("no-such-link");
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PayLink.LinkNotFound.selector, unknown));
        paylink.pay(unknown, PRICE);
    }

    // ---------- payWithAuthorization (EIP-3009, gasless for the buyer) ----------

    function test_payWithAuthorization_relayerSubmits() public {
        bytes32 linkId = _createLink();
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(linkId, PRICE, deadline);

        vm.prank(relayer); // the buyer never sends a transaction
        paylink.payWithAuthorization(linkId, buyer, PRICE, 0, deadline, v, r, s);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(buyer), 95e6);
        assertEq(paylink.paymentOf(linkId).payer, buyer);
    }

    function test_payWithAuthorization_rejectsWrongAmount() public {
        bytes32 linkId = _createLink();
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(linkId, PRICE, deadline);

        vm.prank(relayer);
        vm.expectRevert(
            abi.encodeWithSelector(PayLink.WrongAmount.selector, linkId, PRICE + 1, PRICE)
        );
        paylink.payWithAuthorization(linkId, buyer, PRICE + 1, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_noReplay() public {
        bytes32 linkId = _createLink();
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(linkId, PRICE, deadline);

        paylink.payWithAuthorization(linkId, buyer, PRICE, 0, deadline, v, r, s);

        vm.expectRevert(abi.encodeWithSelector(PayLink.AlreadyPaid.selector, linkId));
        paylink.payWithAuthorization(linkId, buyer, PRICE, 0, deadline, v, r, s);
    }
}
