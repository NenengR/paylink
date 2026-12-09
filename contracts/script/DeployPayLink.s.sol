// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PayLink} from "../src/PayLink.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Deploys PayLink. Same token rules as Deploy.s.sol:
///   - Aevum testnet and `make fork`: uses the real tUSD8.
///   - `make anvil` (chain 31337) only: deploys MockUSD8 first.
///   MERCHANT is not needed here: each link carries its own merchant.
///   Usage (local fork, after `make fork` in another terminal):
///     cast rpc anvil_setBalance <throwaway> 0x8ac7230489e80000 --rpc-url http://127.0.0.1:8555
///     cast rpc anvil_impersonateAccount <throwaway> --rpc-url http://127.0.0.1:8555
///     cd contracts && forge script script/DeployPayLink.s.sol \
///       --rpc-url http://127.0.0.1:8555 --broadcast --unlocked --sender <throwaway>
///   Do NOT run this against Aevum testnet without a funded test keystore (see README).
contract DeployPayLink is Script {
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 constant ANVIL_CHAIN = 31337;
    uint256 constant FORK_CHAIN = 440050;

    function run() external returns (PayLink paylink, address token) {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        if (AEVUM_TUSD8.code.length > 0) {
            token = AEVUM_TUSD8;
        } else {
            require(block.chainid == ANVIL_CHAIN, "tUSD8 not found on this chain. Check the RPC (Aevum testnet is 44005).");
            MockUSD8 mock = new MockUSD8();
            mock.mint(deployer, 1_000e6);
            token = address(mock);
        }
        paylink = new PayLink(IERC20(token));
        vm.stopBroadcast();

        console.log("chainId ", block.chainid);
        console.log("token   ", token);
        console.log("PayLink ", address(paylink));
    }
}
