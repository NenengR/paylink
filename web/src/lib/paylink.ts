import { formatUnits, parseUnits, type Hex } from "viem";

/** A PayLink link as read from `PayLink.linkOf`, plus its payment record. */
export interface PayLinkData {
  creator: `0x${string}`;
  merchant: `0x${string}`;
  amount: bigint;
  expiresAt: bigint;
  createdAt: bigint;
  title: string;
  cancelled: boolean;
}

export interface PayLinkPayment {
  payer: `0x${string}`;
  paidAt: bigint;
  amount: bigint;
}

export type LinkStatus = "paid" | "cancelled" | "expired" | "open";

/** Status from on-chain state. Paid wins over expired: a link paid in time stays paid. */
export function linkStatus(link: PayLinkData | undefined, payment: PayLinkPayment | undefined, nowSec = Math.floor(Date.now() / 1000)): LinkStatus {
  if (!link) return "open";
  if (payment && payment.payer !== "0x0000000000000000000000000000000000000000") return "paid";
  if (link.cancelled) return "cancelled";
  if (link.expiresAt !== 0n && Number(link.expiresAt) <= nowSec) return "expired";
  return "open";
}

export const LINK_STATUS_LABEL: Record<LinkStatus, string> = {
  paid: "Paid",
  cancelled: "Cancelled",
  expired: "Expired",
  open: "Open",
};

/** Plain-language reason a link can't be paid, for the pay page. Null means payable. */
export function unpayableReason(status: LinkStatus): string | null {
  if (status === "paid") return "This link is already paid. Ask the merchant for a new link if you need to pay again.";
  if (status === "cancelled") return "This link was cancelled. Ask the merchant for a new link.";
  if (status === "expired") return "This link has expired. Ask the merchant for a new link.";
  return null;
}

/**
 * Parse a human amount like "5" or "5.25" into tUSD8 base units (6 decimals).
 * Returns null for empty, non-numeric, zero/negative, or more than 6 decimal places.
 */
export function parsePayAmount(input: string, decimals = 6): bigint | null {
  const text = input.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(text)) return null;
  try {
    const value = parseUnits(text, decimals);
    return value > 0n ? value : null;
  } catch {
    return null;
  }
}

export function formatPayAmount(amount: bigint, decimals = 6): string {
  return formatUnits(amount, decimals);
}

/** Expiry choices offered on the create form. 0 = never expires. */
export const EXPIRY_OPTIONS = [
  { id: "none", label: "No expiry", hours: 0 },
  { id: "1h", label: "1 hour", hours: 1 },
  { id: "24h", label: "24 hours", hours: 24 },
  { id: "7d", label: "7 days", hours: 24 * 7 },
] as const;

export function expiryTimestamp(hours: number, nowSec = Math.floor(Date.now() / 1000)): bigint {
  return hours === 0 ? 0n : BigInt(nowSec + hours * 3600);
}

export function expiryLabel(expiresAt: bigint): string {
  if (expiresAt === 0n) return "No expiry";
  return new Date(Number(expiresAt) * 1000).toLocaleString();
}

/** Short, human-friendly label for a bytes32 link id. */
export function linkLabel(linkId: Hex): string {
  return `#${linkId.slice(2, 6).toUpperCase()}-${linkId.slice(-4).toUpperCase()}`;
}
