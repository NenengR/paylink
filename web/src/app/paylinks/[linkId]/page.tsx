"use client";

import { authorizationWindow, erc20Abi, paylinkAbi, paylinkTypedData, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { isHex, type Hash, type Hex } from "viem";
import { useAccount, useConfig, useReadContract, useReadContracts } from "wagmi";
import { readContract, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CheckIcon } from "@/components/Icons";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { expiryLabel, formatPayAmount, linkStatus, LINK_STATUS_LABEL, unpayableReason } from "@/lib/paylink";
import { short } from "@/lib/order";

type Mode = "gasless" | "standard";
type Phase = "idle" | "working" | "done" | "error";

const STEPS: Record<Mode, { title: string; who: string }[]> = {
  gasless: [
    { title: "Sign payment authorization", who: "Your wallet signs. No gas needed." },
    { title: "Relayer submits transaction", who: "A relayer sends it to the chain for you." },
    { title: "Confirmed on chain", who: "The payment is recorded on chain." },
  ],
  standard: [
    { title: "Approve tUSD8", who: "You approve the exact amount, never more." },
    { title: "Pay link", who: "You pay the link from your wallet." },
    { title: "Confirmed on chain", who: "The payment is recorded on chain." },
  ],
};

export default function PayLinkPayPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const paylinkAddress = net.paylink;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const params = useParams<{ linkId: string }>();
  const linkId = params.linkId;
  const validLink = isHex(linkId) && linkId.length === 66;

  const [mode, setMode] = useState<Mode>("gasless");
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [block, setBlock] = useState<bigint | null>(null);

  const relay = useQuery({
    queryKey: ["relay-status-paylink", appChain.id],
    queryFn: async () =>
      (await fetch(`/api/relay?chainId=${appChain.id}&kind=paylink`)).json() as Promise<{ enabled: boolean; relayer: string | null }>,
  });
  const gaslessAvailable = relay.data?.enabled ?? false;

  const linkQuery = useReadContracts({
    contracts: [
      { address: paylinkAddress!, abi: paylinkAbi, functionName: "linkOf", args: [linkId as Hex], chainId: appChain.id },
      { address: paylinkAddress!, abi: paylinkAbi, functionName: "paymentOf", args: [linkId as Hex], chainId: appChain.id },
    ],
    query: { enabled: validLink && Boolean(paylinkAddress) },
  });
  const link = linkQuery.data?.[0]?.result;
  const payment = linkQuery.data?.[1]?.result;
  const exists = Boolean(link && link.creator !== "0x0000000000000000000000000000000000000000");
  const status = linkStatus(
    link ? { creator: link.creator, merchant: link.merchant, amount: link.amount, expiresAt: link.expiresAt, createdAt: link.createdAt, title: link.title, cancelled: link.cancelled } : undefined,
    payment ? { payer: payment.payer, paidAt: payment.paidAt, amount: payment.amount } : undefined,
  );
  const blockedReason = exists ? unpayableReason(status) : null;
  const amount = link?.amount ?? 0n;

  const balance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: onChain && Boolean(token.address) },
  });
  const enoughBalance = balance.data === undefined || balance.data >= amount;
  const busy = phase === "working";
  const canCancel =
    exists &&
    status === "open" &&
    address &&
    (link!.creator.toLowerCase() === address.toLowerCase() || link!.merchant.toLowerCase() === address.toLowerCase());

  function reset(nextMode = mode) {
    setMode(nextMode);
    setStep(0);
    setPhase("idle");
    setError(null);
    setTxHash(null);
    setBlock(null);
  }

  /** Re-read the link right before any signature or gas is spent. */
  async function assertPayable() {
    if (!paylinkAddress || !validLink) return;
    const [paid, cancelled, expired] = await Promise.all([
      readContract(config, { address: paylinkAddress, abi: paylinkAbi, functionName: "isPaid", args: [linkId as Hex], chainId: appChain.id }),
      readContract(config, { address: paylinkAddress, abi: paylinkAbi, functionName: "isCancelled", args: [linkId as Hex], chainId: appChain.id }),
      readContract(config, { address: paylinkAddress, abi: paylinkAbi, functionName: "isExpired", args: [linkId as Hex], chainId: appChain.id }),
    ]);
    if (paid) throw new Error("This link is already paid. Ask the merchant for a new link if you need to pay again.");
    if (cancelled) throw new Error("This link was cancelled. Ask the merchant for a new link.");
    if (expired) throw new Error("This link has expired. Ask the merchant for a new link.");
  }

  async function payGasless() {
    if (!address || !paylinkAddress || !token.address || !validLink) return;
    await assertPayable();
    // 1. Sign. The nonce comes from the contract and ties this signature to this link.
    const nonce = await readContract(config, { address: paylinkAddress, abi: paylinkAbi, functionName: "authorizationNonce", args: [linkId as Hex], chainId: appChain.id });
    const { validAfter, validBefore } = authorizationWindow(600);
    const signature = await signTypedData(config, {
      account: address,
      ...paylinkTypedData(appChain.id, token.address, { from: address, to: paylinkAddress, value: amount, validAfter, validBefore, nonce }),
    });
    setStep(1);
    // 2. Hand it to the relayer (web/src/app/api/relay/route.ts).
    const res = await fetch("/api/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: appChain.id,
        linkId,
        from: address,
        amount: amount.toString(),
        validAfter: validAfter.toString(),
        validBefore: validBefore.toString(),
        signature,
      }),
    });
    const data = (await res.json()) as { hash?: Hash; error?: string };
    if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the payment.");
    setTxHash(data.hash);
    setStep(2);
    return data.hash;
  }

  async function payStandard() {
    if (!address || !paylinkAddress || !token.address || !validLink) return;
    await assertPayable();
    // 1. Approve exactly the link amount, never an unlimited amount.
    const allowance = await readContract(config, { address: token.address, abi: erc20Abi, functionName: "allowance", args: [address, paylinkAddress], chainId: appChain.id });
    if (allowance < amount) {
      const approveHash = await writeContract(config, { address: token.address, abi: erc20Abi, functionName: "approve", args: [paylinkAddress, amount], chainId: appChain.id });
      await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
    }
    setStep(1);
    // 2. Pay the exact link amount. Simulate first: a revert shows up here with its reason.
    const { request } = await simulateContract(config, { account: address, address: paylinkAddress, abi: paylinkAbi, functionName: "pay", args: [linkId as Hex, amount], chainId: appChain.id });
    const hash = await writeContract(config, request);
    setTxHash(hash);
    setStep(2);
    return hash;
  }

  async function onPay() {
    setError(null);
    setPhase("working");
    setStep(0);
    try {
      const hash = mode === "gasless" ? await payGasless() : await payStandard();
      if (!hash) throw new Error("Connect your wallet first.");
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was charged.");
      setBlock(receipt.blockNumber);
      setStep(3);
      setPhase("done");
      void linkQuery.refetch();
      void balance.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  async function onCancel() {
    if (!address || !paylinkAddress || !validLink) return;
    setError(null);
    try {
      const { request } = await simulateContract(config, { account: address, address: paylinkAddress, abi: paylinkAbi, functionName: "cancel", args: [linkId as Hex], chainId: appChain.id });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The cancel transaction reverted on chain.");
      void linkQuery.refetch();
    } catch (e) {
      setError(explain(e));
    }
  }

  if (!validLink) {
    return (
      <main className="shell">
        <h1>Link not found</h1>
        <p className="lede">That payment link id isn&apos;t valid. Link ids are 32-byte hex values (0x + 64 characters).</p>
      </main>
    );
  }

  const cta = (() => {
    if (!isConnected) return "Connect a wallet to pay";
    if (!onChain) return "Switch network to pay";
    if (!paylinkAddress) return "Deploy PayLink first";
    if (blockedReason) return "This link can't be paid";
    if (phase === "done") return "Paid";
    if (phase === "error") return mode === "gasless" ? "Sign again" : "Try again";
    if (busy) return ["Check your wallet…", mode === "gasless" ? "Waiting for relayer…" : "Check your wallet…", "Confirming…"][step] ?? "Working…";
    return mode === "gasless" ? `Sign & pay ${formatPayAmount(amount, token.decimals)} ${token.symbol}` : `Approve & pay ${formatPayAmount(amount, token.decimals)} ${token.symbol}`;
  })();
  const ctaDisabled = !onChain || !paylinkAddress || busy || Boolean(blockedReason) || phase === "done" || !enoughBalance;
  // A link that is already paid shows every step done, never "Waiting".
  const shownStep = status === "paid" ? 3 : step;

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <h1>{link ? link.title || "Payment link" : "Payment link"}</h1>
          <p className="lede">Pay this link once, in full, in {token.symbol}. The money goes straight to the merchant.</p>
        </div>
      </div>

      <div className="row">
        <section className="card stack" aria-label="Link" style={{ flex: "1 1 340px" }}>
          {!paylinkAddress ? (
            <p className="empty">No PayLink configured for {net.label}.</p>
          ) : linkQuery.isLoading ? (
            <p className="empty">Reading the link from {appChain.name}…</p>
          ) : linkQuery.isError || !exists ? (
            <div className="stack">
              <span className="status-pill warn">Not found</span>
              <p style={{ color: "var(--text-muted)" }}>
                No payment link with this id exists on {appChain.name}. Check the link and the network, then try again.{" "}
                <button type="button" className="btn small" onClick={() => void linkQuery.refetch()}>
                  Try again
                </button>
              </p>
            </div>
          ) : (
            <>
              <div className="check-top" style={{ alignItems: "center" }}>
                <span className={`status-pill ${status === "paid" ? "good" : status === "open" ? "warn" : ""}`}>{LINK_STATUS_LABEL[status]}</span>
                <span className="fine">Created {new Date(Number(link!.createdAt) * 1000).toLocaleString()}</span>
              </div>
              <div className="receipt-amount">
                {formatPayAmount(amount, token.decimals)} <small style={{ fontSize: "0.4em", color: "var(--text-muted)" }}>{token.symbol}</small>
              </div>
              <dl className="kv" style={{ fontSize: 13 }}>
                <dt>Link id</dt>
                <dd>{linkId}</dd>
                <dt>Merchant</dt>
                <dd>{short(link!.merchant)}</dd>
                <dt>Created by</dt>
                <dd>{short(link!.creator)}</dd>
                <dt>Expires</dt>
                <dd>{expiryLabel(link!.expiresAt)}</dd>
                <dt>Your balance</dt>
                <dd>{balance.data !== undefined ? `${formatPayAmount(balance.data, token.decimals)} ${token.symbol}` : "—"}</dd>
                {status === "paid" && payment && (
                  <>
                    <dt>Paid by</dt>
                    <dd>{short(payment.payer)}</dd>
                    <dt>Paid at</dt>
                    <dd>{new Date(Number(payment.paidAt) * 1000).toLocaleString()}</dd>
                  </>
                )}
              </dl>
              {canCancel && (
                <button type="button" className="btn secondary small" onClick={() => void onCancel()}>
                  Cancel link
                </button>
              )}
            </>
          )}
        </section>

        <section className="card action stack" aria-label="Payment" style={{ flex: "1.3 1 420px" }}>
          <div className="modes" role="radiogroup" aria-label="Payment mode">
            {(
              [
                { id: "gasless", title: "Gasless", tag: "EIP-3009", desc: gaslessAvailable ? "Sign once. A relayer submits it. You need no tQDAY." : "Off: set RELAYER_PRIVATE_KEY in web/.env.local to enable." },
                { id: "standard", title: "Standard", tag: "approve + pay", desc: "Two wallet transactions. You pay gas in tQDAY." },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                role="radio"
                className="mode"
                aria-checked={mode === m.id}
                disabled={busy || (m.id === "gasless" && !gaslessAvailable)}
                onClick={() => reset(m.id)}
              >
                <span className="mode-top">
                  {m.title}
                  <span className="tag">{m.tag}</span>
                </span>
                <span className="mode-desc">{m.desc}</span>
              </button>
            ))}
          </div>

          <ol className="steps">
            {STEPS[mode].map((s, i) => {
              const done = shownStep > i;
              const active = busy && shownStep === i;
              return (
                <li key={s.title} className={`step ${done ? "done" : active ? "active" : ""}`}>
                  <div className="step-dot">{done ? <CheckIcon /> : i + 1}</div>
                  <div className="step-body">
                    <div className="step-top">
                      <span className="step-title">{s.title}</span>
                      <span className="step-state">{done ? "Done" : active ? "In progress…" : "Waiting"}</span>
                    </div>
                    <p className="step-who">{s.who}</p>
                  </div>
                </li>
              );
            })}
          </ol>

          {blockedReason && phase !== "done" && (
            <div className={`notice ${status === "paid" ? "good" : "warn"}`} role="status">
              <strong>{LINK_STATUS_LABEL[status]}</strong>
              <span>{blockedReason}</span>
            </div>
          )}

          {!enoughBalance && phase !== "done" && !blockedReason && (
            <div className="notice warn" role="status">
              <strong>Not enough {token.symbol}</strong>
              <span>
                This link needs {formatPayAmount(amount, token.decimals)} {token.symbol}. See the <Link href="/setup">Setup</Link> page for how to get
                test tokens.
              </span>
            </div>
          )}

          {error && (
            <div className="notice bad" role="alert">
              <strong>Payment didn&apos;t go through</strong>
              <span>{error}</span>
            </div>
          )}

          {phase === "done" && txHash && (
            <div className="notice good" role="status">
              <div className="row-between">
                <strong>
                  Paid {formatPayAmount(amount, token.decimals)} {token.symbol}
                  {block !== null ? ` · confirmed in block ${block.toLocaleString("en-US")}` : ""}
                </strong>
                <span style={{ display: "flex", gap: 16 }}>
                  {hasExplorer && (
                    <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                      Explorer
                    </a>
                  )}
                  <Link href={`/paylinks/${linkId}/receipt?tx=${txHash}&chain=${appChain.id}`}>View receipt</Link>
                </span>
              </div>
            </div>
          )}

          <button type="button" className="btn big block" disabled={ctaDisabled} onClick={() => void onPay()}>
            {cta}
          </button>
          <p className="fine">
            {mode === "gasless"
              ? "The signature is valid for 10 minutes, for this exact amount, and only for this link."
              : "The approval is for the exact link amount, never unlimited."}
          </p>
        </section>
      </div>
    </main>
  );
}
