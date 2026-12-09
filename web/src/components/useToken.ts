"use client";

import { erc20Abi, paylinkAbi, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import type { Address } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { useNetwork } from "@/lib/network";

/**
 * The payment token. Read from PayLink.token() when a PayLink is configured, otherwise from
 * Checkout.token() (works for the local MockUSD8 too); otherwise tUSD8 on Aevum.
 * PayLink and Checkout both point at the same token on any network.
 */
export function useToken() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const checkoutAddress = net.paylink ?? net.checkout;
  const fromCheckout = useReadContract({
    address: checkoutAddress,
    abi: paylinkAbi,
    functionName: "token",
    chainId: appChain.id,
    query: { enabled: Boolean(checkoutAddress) },
  });
  const address: Address | undefined = fromCheckout.data ?? (net.key === "local" ? undefined : TUSD8_ADDRESS);
  const meta = useReadContracts({
    contracts: address
      ? [
          { address, abi: erc20Abi, functionName: "decimals", chainId: appChain.id },
          { address, abi: erc20Abi, functionName: "symbol", chainId: appChain.id },
        ]
      : [],
    query: { enabled: Boolean(address) },

  });
  const decimals = (meta.data?.[0]?.result as number | undefined) ?? 6;
  const symbol = (meta.data?.[1]?.result as string | undefined) ?? "tUSD8";
  return { address, decimals, symbol, isLoading: fromCheckout.isLoading || meta.isLoading };
}
