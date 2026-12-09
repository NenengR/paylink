"use client";

import { addressUrl, paylinkAbi, txUrl } from "@aevum-kit/aevum";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { formatUnits, isHash, isHex, parseEventLogs, type Hex } from "viem";
import { useReadContracts, useTransactionReceipt } from "wagmi";
import { useToken } from "@/components/useToken";
import { networkByChainId } from "@/lib/env";
import { useNetwork } from "@/lib/network";
import { expiryLabel, formatPayAmount, linkLabel } from "@/lib/paylink";
import { short } from "@/lib/order";

const ZERO = "0x0000000000000000000000000000000000000000";

export default function PayLinkReceiptPage() {
  const { net: appNet } = useNetwork();
  const params = useParams<{ linkId: string }>();
  const search = useSearchParams();
  // Receipt links carry their chain, so they still work after you switch networks.
  const net = networkByChainId(Number(search.get("chain"))) ?? appNet;
  const appChain = net.chain;
  const paylinkAddress = net.paylink;
  const hasExplorer = net.hasExplorer;
  const linkId = params.linkId;
  const rawTx = search.get("tx");
  // Anything else in ?tx= is ignored, never shown: a receipt must not display text from the URL.
  const tx = rawTx && isHash(rawTx) ? rawTx : undefined;
  const validLink = isHex(linkId) && linkId.length === 66;
  const token = useToken();

  const data = useReadContracts({
    contracts: [
      { address: paylinkAddress!, abi: paylinkAbi, functionName: "linkOf", args: [linkId as Hex], chainId: appChain.id },
      { address: paylinkAddress!, abi: paylinkAbi, functionName: "paymentOf", args: [linkId as Hex], chainId: appChain.id },
    ],
    query: { enabled: validLink && Boolean(paylinkAddress) },
  });
  const receipt = useTransactionReceipt({ hash: tx, chainId: appChain.id, query: { enabled: Boolean(tx) } });

  if (!validLink) {
    return (
      <main className="shell">
        <h1>Receipt not found</h1>
        <p className="lede">That payment link id isn&apos;t valid. Link ids are 32-byte hex values (0x + 64 characters).</p>
      </main>
    );
  }

  const link = data.data?.[0]?.result;
  const p = data.data?.[1]?.result;
  const paid = Boolean(p && p.payer !== ZERO);
  // Only show transaction details if that transaction really emitted Paid for this link.
  const paidLog =
    receipt.data && paylinkAddress
      ? parseEventLogs({ abi: paylinkAbi, logs: receipt.data.logs, eventName: "Paid" }).find(
          (l) => l.address.toLowerCase() === paylinkAddress.toLowerCase() && l.args.linkId.toLowerCase() === linkId.toLowerCase(),
        )
      : undefined;
  const txMatches = Boolean(paidLog);

  return (
    <main className="shell" style={{ maxWidth: 760 }}>
      <div>
        <p className="eyebrow">Receipt · PayLink · read from {appChain.name}</p>
        <h1>
          {link?.title ? `${link.title} ` : ""}({linkLabel(linkId as Hex)})
        </h1>
      </div>

      <section className="card stack">
        {!paylinkAddress ? (
          <div className="stack">
            <span className="status-pill warn">Can&apos;t check</span>
            <p style={{ color: "var(--text-muted)" }}>No PayLink is configured for {appChain.name} in this app.</p>
          </div>
        ) : data.isLoading ? (
          <p className="empty">Reading PayLink.paymentOf…</p>
        ) : data.isError ? (
          <div className="stack">
            <span className="status-pill warn">Can&apos;t check</span>
            <p style={{ color: "var(--text-muted)" }}>
              Couldn&apos;t read the payment from {appChain.name}. The RPC may be busy.{" "}
              <button type="button" className="btn small" onClick={() => void data.refetch()}>
                Try again
              </button>
            </p>
          </div>
        ) : !paid ? (
          <div className="stack">
            <span className="status-pill warn">Not paid</span>
            <p style={{ color: "var(--text-muted)" }}>
              No payment is recorded for this link on {appChain.name}. If you just paid, wait a few seconds and refresh.
            </p>
          </div>
        ) : (
          <>
            <div className="check-top" style={{ alignItems: "center" }}>
              <span className="status-pill good">Paid</span>
              <span className="fine">{new Date(Number(p!.paidAt) * 1000).toLocaleString()}</span>
            </div>
            <div className="receipt-amount">
              {formatUnits(p!.amount, token.decimals)} <small style={{ fontSize: "0.4em", color: "var(--text-muted)" }}>{token.symbol}</small>
            </div>
            <dl className="kv">
              <dt>Link id</dt>
              <dd>{linkId}</dd>
              {link && (
                <>
                  <dt>Title</dt>
                  <dd>{link.title || "—"}</dd>
                  <dt>Merchant</dt>
                  <dd>{hasExplorer ? <a href={addressUrl(link.merchant)} target="_blank" rel="noreferrer">{link.merchant}</a> : link.merchant}</dd>
                  <dt>Expires</dt>
                  <dd>{expiryLabel(link.expiresAt)}</dd>
                </>
              )}
              <dt>Payer</dt>
              <dd>{hasExplorer ? <a href={addressUrl(p!.payer)} target="_blank" rel="noreferrer">{p!.payer}</a> : p!.payer}</dd>
              <dt>PayLink</dt>
              <dd>{paylinkAddress}</dd>
              {txMatches && receipt.data && (
                <>
                  <dt>Block</dt>
                  <dd>{receipt.data.blockNumber.toString()}</dd>
                  <dt>Gas used</dt>
                  <dd>{receipt.data.gasUsed.toString()}</dd>
                  <dt>Submitted by</dt>
                  <dd>{receipt.data.from}</dd>
                  <dt>Transaction</dt>
                  <dd>{hasExplorer ? <a href={txUrl(tx!)} target="_blank" rel="noreferrer">{tx}</a> : tx}</dd>
                </>
              )}
            </dl>
            {tx && receipt.data && !txMatches && (
              <p className="fine">The transaction in this link isn&apos;t the payment for this link, so it isn&apos;t shown.</p>
            )}
            {txMatches && receipt.data && p && receipt.data.from.toLowerCase() !== p.payer.toLowerCase() && (
              <p className="fine">The payer didn&apos;t send this transaction: a relayer submitted the payer&apos;s signature (gasless mode).</p>
            )}
          </>
        )}
      </section>

      <p className="fine">
        This page trusts nothing but the chain: it calls <code>PayLink.paymentOf(linkId)</code> and checks the amount against the link.{" "}
        <Link href={`/paylinks/${linkId}`}>Back to the link</Link> · <Link href="/paylinks">All links</Link>
      </p>
      <p className="fine">Merchant {link ? short(link.merchant) : ""} · link amount {link ? `${formatPayAmount(link.amount, token.decimals)} ${token.symbol}` : "—"}</p>
    </main>
  );
}
