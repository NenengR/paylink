"use client";

import { getLogsChunked, paylinkAbi } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { formatUnits, getAbiItem, isAddress, parseEventLogs, type Hash, type Hex, type PublicClient } from "viem";
import { useAccount, useConfig, usePublicClient } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CheckIcon } from "@/components/Icons";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { EXPIRY_OPTIONS, expiryLabel, expiryTimestamp, formatPayAmount, linkLabel, linkStatus, LINK_STATUS_LABEL, parsePayAmount } from "@/lib/paylink";

type Phase = "idle" | "working" | "done" | "error";

interface LinkRow {
  linkId: Hex;
  creator: `0x${string}`;
  merchant: `0x${string}`;
  amount: bigint;
  expiresAt: bigint;
  createdAt: bigint;
  title: string;
  cancelled: boolean;
  payer: `0x${string}`;
  paidAt: bigint;
  paidAmount: bigint;
}

const ZERO = "0x0000000000000000000000000000000000000000" as const;

export default function PayLinksPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const paylinkAddress = net.paylink;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;

  const [title, setTitle] = useState("");
  const [amountText, setAmountText] = useState("");
  const [merchant, setMerchant] = useState("");
  const [expiryId, setExpiryId] = useState<string>("none");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [createdLinkId, setCreatedLinkId] = useState<Hex | null>(null);
  const [createdTx, setCreatedTx] = useState<Hash | null>(null);
  const [copied, setCopied] = useState(false);
  const [onlyMine, setOnlyMine] = useState(true);
  const [cancelling, setCancelling] = useState<Hex | null>(null);

  const merchantAddress = (merchant.trim() || address || "") as `0x${string}`;
  const amount = parsePayAmount(amountText, token.decimals);
  const expiryHours = EXPIRY_OPTIONS.find((o) => o.id === expiryId)?.hours ?? 0;

  const linksQuery = useQuery({
    queryKey: ["paylink-links", appChain.id, paylinkAddress, onlyMine ? address : "all"],
    enabled: Boolean(client && paylinkAddress),
    queryFn: async (): Promise<LinkRow[]> => {
      const head = await client!.getBlockNumber();
      const from = net.deployBlock !== undefined ? net.deployBlock : head > 5000n ? head - 5000n + 1n : 0n;
      const created = await getLogsChunked(client!, {
        address: paylinkAddress!,
        event: getAbiItem({ abi: paylinkAbi, name: "LinkCreated" }),
        fromBlock: from,
        toBlock: head,
      });
      const rows: LinkRow[] = [];
      for (const log of created) {
        const linkId = log.args.linkId as Hex;
        const [link, payment] = await Promise.all([
          client!.readContract({ address: paylinkAddress!, abi: paylinkAbi, functionName: "linkOf", args: [linkId] }),
          client!.readContract({ address: paylinkAddress!, abi: paylinkAbi, functionName: "paymentOf", args: [linkId] }),
        ]);
        if (onlyMine && address) {
          const mine = link.creator.toLowerCase() === address.toLowerCase() || link.merchant.toLowerCase() === address.toLowerCase();
          if (!mine) continue;
        }
        rows.push({
          linkId,
          creator: link.creator,
          merchant: link.merchant,
          amount: link.amount,
          expiresAt: link.expiresAt,
          createdAt: link.createdAt,
          title: link.title,
          cancelled: link.cancelled,
          payer: payment.payer,
          paidAt: payment.paidAt,
          paidAmount: payment.amount,
        });
      }
      return rows.reverse();
    },
  });

  const rows = linksQuery.data ?? [];
  const received = rows.reduce((sum, r) => (r.payer !== ZERO && address && r.merchant.toLowerCase() === address.toLowerCase() ? sum + r.paidAmount : sum), 0n);
  const paidCount = rows.filter((r) => r.payer !== ZERO).length;
  const openCount = rows.filter((r) => linkStatus(r, { payer: r.payer, paidAt: r.paidAt, amount: r.paidAmount }) === "open").length;

  async function onCreate() {
    if (!address || !paylinkAddress || !token.address) return;
    setError(null);
    setCreatedLinkId(null);
    if (!title.trim()) {
      setError("Give the link a title, for example \"Kopi susu gula aren\".");
      setPhase("error");
      return;
    }
    if (amount === null) {
      setError(`Enter an amount in ${token.symbol}, for example 5 or 5.25.`);
      setPhase("error");
      return;
    }
    if (!isAddress(merchantAddress)) {
      setError("The merchant address isn't a valid wallet address.");
      setPhase("error");
      return;
    }
    setPhase("working");
    try {
      const expiresAt = expiryTimestamp(expiryHours);
      const { request } = await simulateContract(config, {
        account: address,
        address: paylinkAddress,
        abi: paylinkAbi,
        functionName: "createLink",
        args: [merchantAddress, amount, expiresAt, title.trim()],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was created.");
      const created = parseEventLogs({ abi: paylinkAbi, logs: receipt.logs, eventName: "LinkCreated" }).find(
        (l) => l.address.toLowerCase() === paylinkAddress.toLowerCase(),
      );
      if (!created) throw new Error("The link was created but its id wasn't in the receipt. Refresh the list below.");
      setCreatedLinkId(created.args.linkId);
      setCreatedTx(hash);
      setPhase("done");
      void linksQuery.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  async function onCancel(linkId: Hex) {
    if (!address || !paylinkAddress) return;
    setCancelling(linkId);
    setError(null);
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: paylinkAddress,
        abi: paylinkAbi,
        functionName: "cancel",
        args: [linkId],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The cancel transaction reverted on chain.");
      void linksQuery.refetch();
    } catch (e) {
      setError(explain(e));
    } finally {
      setCancelling(null);
    }
  }

  async function copyLink(linkId: Hex) {
    const url = `${window.location.origin}/paylinks/${linkId}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Couldn't copy automatically. Copy the link from the address bar.");
    }
  }

  const canCreate = onChain && Boolean(paylinkAddress) && phase !== "working";
  const cta = !isConnected
    ? "Connect a wallet to create a link"
    : !onChain
      ? "Switch network to create a link"
      : !paylinkAddress
        ? "Deploy PayLink first"
        : phase === "working"
          ? "Check your wallet…"
          : "Create payment link";

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <h1>Get paid in stablecoins with a payment link.</h1>
          <p className="lede">
            Create a link for an exact amount in {token.symbol}. Your customer pays it once, in full, and the money lands straight in your
            wallet. Every payment leaves an on-chain receipt you can verify.
          </p>
          <ul className="trust">
            <li className="trust-item">
              <CheckIcon /> Exact amount, enforced on chain
            </li>
            <li className="trust-item">
              <CheckIcon /> No gas for your customer with gasless pay
            </li>
            <li className="trust-item">
              <CheckIcon /> A verifiable receipt for every payment
            </li>
          </ul>
        </div>
        {isConnected && rows.length > 0 && (
          <div className="score" aria-live="polite">
            <span className="score-num">
              {formatPayAmount(received, token.decimals)} <small style={{ fontSize: 20 }}>{token.symbol}</small>
            </span>
            <span className="fine">
              received · {paidCount} paid · {openCount} open
            </span>
          </div>
        )}
      </div>

      {!paylinkAddress ? (
        <div className="card empty">
          No PayLink configured for {net.label}. Set <code>NEXT_PUBLIC_PAYLINK_{net.key.toUpperCase()}</code> in <code>web/.env.local</code>.
        </div>
      ) : (
        <div className="row">
          <section className="card action stack" aria-label="Create a payment link" style={{ flex: "1 1 340px" }}>
            <div>
              <h2>Create payment link</h2>
              <p className="sub">The price is fixed on chain. A buyer who pays a different amount is rejected.</p>
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 14, fontWeight: 600 }}>
              Title
              <input className="field" value={title} maxLength={80} placeholder="Kopi susu gula aren" onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 14, fontWeight: 600 }}>
              Amount ({token.symbol})
              <input className="field mono" value={amountText} inputMode="decimal" placeholder="5.00" onChange={(e) => setAmountText(e.target.value)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 14, fontWeight: 600 }}>
              Merchant address
              <input
                className="field mono"
                value={merchant}
                placeholder={address ?? "0x… (defaults to your wallet)"}
                onChange={(e) => setMerchant(e.target.value)}
              />
              <span style={{ fontWeight: 400, fontSize: 13, color: "var(--text-muted)" }}>Leave empty to receive payments yourself.</span>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 14, fontWeight: 600 }}>
              Expiry
              <select className="field" value={expiryId} onChange={(e) => setExpiryId(e.target.value)}>
                {EXPIRY_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>

            {error && (
              <div className="notice bad" role="alert">
                <strong>Couldn&apos;t create the link</strong>
                <span>{error}</span>
              </div>
            )}

            {phase === "done" && createdLinkId && (
              <div className="notice good" role="status">
                <strong>Link created</strong>
                <span>
                  Share it:{" "}
                  <Link href={`/paylinks/${createdLinkId}`}>{linkLabel(createdLinkId)}</Link>
                </span>
                <span style={{ display: "flex", gap: 16 }}>
                  <button type="button" className="btn small secondary" onClick={() => void copyLink(createdLinkId)}>
                    {copied ? "Copied!" : "Copy link"}
                  </button>
                  {createdTx && (
                    <Link href={`/paylinks/${createdLinkId}/receipt?tx=${createdTx}&chain=${appChain.id}`}>View receipt</Link>
                  )}
                </span>
              </div>
            )}

            <button type="button" className="btn big block" disabled={!canCreate} onClick={() => void onCreate()}>
              {cta}
            </button>
            <p className="fine">Creating a link costs a little gas. The buyer pays the link amount, never more.</p>
          </section>

          <section className="card flush" aria-label="Your links" style={{ flex: "1.6 1 520px" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", padding: "16px 20px", borderBottom: "1px solid var(--line)" }}>
              <h2 style={{ margin: 0 }}>Your links</h2>
              <label style={{ display: "inline-flex", gap: 8, alignItems: "center", marginLeft: "auto", fontSize: 14, color: "var(--text-muted)" }}>
                <input type="checkbox" checked={onlyMine} disabled={!address} onChange={(e) => setOnlyMine(e.target.checked)} />
                Only my links
              </label>
              <button type="button" className="btn small secondary" onClick={() => void linksQuery.refetch()} disabled={linksQuery.isFetching}>
                Refresh
              </button>
            </div>

            {linksQuery.isFetching && !linksQuery.data && <p className="empty">Reading LinkCreated events…</p>}
            {linksQuery.error && <p className="empty">Couldn&apos;t read links: {(linksQuery.error as Error).message}</p>}
            {linksQuery.data && rows.length === 0 && (
              <p className="empty">
                No links yet. Create your first link on the left, or uncheck &quot;Only my links&quot; to see everyone&apos;s.
              </p>
            )}
            {rows.length > 0 && (
              <div className="table-wrap links-table">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Link</th>
                      <th>Title</th>
                      <th className="right">Amount</th>
                      <th>Status</th>
                      <th>Expires</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const status = linkStatus(r, { payer: r.payer, paidAt: r.paidAt, amount: r.paidAmount });
                      const canCancel =
                        status === "open" && address && (r.creator.toLowerCase() === address.toLowerCase() || r.merchant.toLowerCase() === address.toLowerCase());
                      return (
                        <tr key={r.linkId}>
                          <td className="mono">
                            <Link href={`/paylinks/${r.linkId}`}>{linkLabel(r.linkId)}</Link>
                          </td>
                          <td>{r.title || "—"}</td>
                          <td className="right num">
                            {formatUnits(r.amount, token.decimals)} {token.symbol}
                          </td>
                          <td>
                            <span className={`status-pill ${status === "paid" ? "good" : status === "open" ? "warn" : ""}`}>
                              {LINK_STATUS_LABEL[status]}
                            </span>
                          </td>
                          <td>{expiryLabel(r.expiresAt)}</td>
                          <td style={{ display: "flex", gap: 14 }}>
                            <Link href={`/paylinks/${r.linkId}`}>Pay</Link>
                            {status === "paid" && <Link href={`/paylinks/${r.linkId}/receipt?chain=${appChain.id}`}>View receipt</Link>}
                            {canCancel && (
                              <button
                                type="button"
                                className="btn small ghost"
                                disabled={cancelling === r.linkId}
                                onClick={() => void onCancel(r.linkId)}
                              >
                                {cancelling === r.linkId ? "Cancelling…" : "Cancel link"}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {rows.length > 0 && (
              <div className="link-cards">
                {rows.map((r) => {
                  const status = linkStatus(r, { payer: r.payer, paidAt: r.paidAt, amount: r.paidAmount });
                  const canCancel =
                    status === "open" && address && (r.creator.toLowerCase() === address.toLowerCase() || r.merchant.toLowerCase() === address.toLowerCase());
                  return (
                    <article className="link-card" key={r.linkId}>
                      <div className="link-card-top">
                        <span className="link-card-title">{r.title || "Payment link"}</span>
                        <span className="link-card-amount">
                          {formatUnits(r.amount, token.decimals)} {token.symbol}
                        </span>
                      </div>
                      <div className="link-card-meta">
                        <Link href={`/paylinks/${r.linkId}`} className="mono">
                          {linkLabel(r.linkId)}
                        </Link>{" "}
                        · {expiryLabel(r.expiresAt)}
                      </div>
                      <div className="link-card-actions">
                        <span className={`status-pill ${status === "paid" ? "good" : status === "open" ? "warn" : ""}`}>
                          {LINK_STATUS_LABEL[status]}
                        </span>
                        <Link href={`/paylinks/${r.linkId}`}>Pay</Link>
                        {status === "paid" && <Link href={`/paylinks/${r.linkId}/receipt?chain=${appChain.id}`}>View receipt</Link>}
                        {canCancel && (
                          <button
                            type="button"
                            className="btn small ghost"
                            disabled={cancelling === r.linkId}
                            onClick={() => void onCancel(r.linkId)}
                          >
                            {cancelling === r.linkId ? "Cancelling…" : "Cancel link"}
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      <section className="how" aria-label="How it works">
        <div className="how-step">
          <span className="how-num" aria-hidden="true">
            1
          </span>
          <div>
            <h3>Create a link with a fixed price</h3>
            <p>The amount is locked on chain. No account, no invoice software.</p>
          </div>
        </div>
        <div className="how-step">
          <span className="how-num" aria-hidden="true">
            2
          </span>
          <div>
            <h3>Share it with your customer</h3>
            <p>Send the link anywhere: chat, email, or a QR code.</p>
          </div>
        </div>
        <div className="how-step">
          <span className="how-num" aria-hidden="true">
            3
          </span>
          <div>
            <h3>Get paid, with a receipt</h3>
            <p>The money goes straight to the merchant wallet, and the payment is recorded on chain.</p>
          </div>
        </div>
      </section>
    </main>
  );
}
