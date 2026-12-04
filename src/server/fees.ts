import type { FeeConfig } from './config';

/** Stripe's maximum charge amount for most currencies (in minor units). */
export const MAX_TOTAL = 99_999_999;
/** Stripe's minimum charge for USD is 50 cents. */
export const MIN_TOTAL = 50;

export class AmountError extends Error {
  override name = 'AmountError';
}

export function assertMinorUnits(value: unknown, name: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new AmountError(`${name} must be an integer number of minor units (cents)`);
  }
  if (value < 0) throw new AmountError(`${name} must not be negative`);
}

/**
 * value * numerator / denominator, rounded half up, in integer math only.
 * All inputs are non-negative integers.
 */
export function mulDivRound(value: number, numerator: number, denominator: number): number {
  if (denominator <= 0) throw new AmountError('denominator must be positive');
  const n = BigInt(value) * BigInt(numerator);
  const d = BigInt(denominator);
  return Number((n * 2n + d) / (2n * d));
}

export interface PaymentBreakdown {
  amount: number;
  tip: number;
  total: number;
  applicationFee: number;
  /** What the seller keeps before refunds or disputes. */
  sellerNet: number;
}

export function computePaymentBreakdown(amount: number, tip: number, fee: FeeConfig): PaymentBreakdown {
  assertMinorUnits(amount, 'amount');
  assertMinorUnits(tip, 'tip');
  if (amount === 0) throw new AmountError('amount must be greater than zero');
  const total = amount + tip;
  if (total < MIN_TOTAL) throw new AmountError(`total must be at least ${MIN_TOTAL} minor units`);
  if (total > MAX_TOTAL) throw new AmountError(`total must be at most ${MAX_TOTAL} minor units`);

  const feeBase = fee.onTips ? total : amount;
  const raw = mulDivRound(feeBase, fee.bps, 10_000) + fee.fixed;
  // Never take the whole payment. Stripe rejects application_fee_amount >= amount.
  const applicationFee = Math.min(raw, total - 1);
  return { amount, tip, total, applicationFee, sellerNet: total - applicationFee };
}

/**
 * Splits `total` across `weights` in proportion, so the parts always add back
 * to exactly `total` (largest remainder method). Used to attribute a fee refund
 * across several refunds without losing or inventing a cent.
 */
export function splitProportionally(total: number, weights: number[]): number[] {
  assertMinorUnits(total, 'total');
  weights.forEach((w, i) => assertMinorUnits(w, `weights[${i}]`));
  const sum = weights.reduce((a, b) => a + b, 0);
  if (weights.length === 0) return [];
  if (sum === 0) return weights.map((_, i) => (i === weights.length - 1 ? total : 0));
  const bigSum = BigInt(sum);
  const products = weights.map((w) => BigInt(w) * BigInt(total));
  const base = products.map((p) => Number(p / bigSum));
  let left = total - base.reduce((a, b) => a + b, 0);
  const order = products
    .map((p, i) => ({ i, rem: p % bigSum }))
    .sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
  for (const { i } of order) {
    if (left === 0) break;
    base[i] = (base[i] ?? 0) + 1;
    left--;
  }
  return base;
}

export interface RefundBreakdown {
  refund: number;
  /** Pulled back from the seller's balance (reverse_transfer). */
  transferReversal: number;
  /** Returned from the platform to the seller (refund_application_fee). */
  applicationFeeRefund: number;
  /** Change to the seller's balance (negative). */
  sellerDelta: number;
  /** Change to the platform's balance (negative). */
  platformDelta: number;
}

/**
 * What a refund does to each balance for a destination charge with
 * application_fee_amount, refunded with reverse_transfer and refund_application_fee.
 * Both reversals are proportional to the refunded share of the charge. The fee
 * refund is computed on the cumulative refunded amount so many partial refunds
 * add up to the same total as one full refund.
 */
export function computeRefundBreakdown(input: {
  refund: number;
  total: number;
  transferAmount: number;
  applicationFee: number;
  alreadyRefunded: number;
}): RefundBreakdown {
  const { refund, total, transferAmount, applicationFee, alreadyRefunded } = input;
  assertMinorUnits(refund, 'refund');
  assertMinorUnits(alreadyRefunded, 'alreadyRefunded');
  if (refund === 0) throw new AmountError('refund must be greater than zero');
  if (alreadyRefunded + refund > total) throw new AmountError('refund exceeds the refundable amount');

  const after = alreadyRefunded + refund;
  const transferReversal =
    mulDivRound(after, transferAmount, total) - mulDivRound(alreadyRefunded, transferAmount, total);
  const applicationFeeRefund =
    mulDivRound(after, applicationFee, total) - mulDivRound(alreadyRefunded, applicationFee, total);
  return {
    refund,
    transferReversal,
    applicationFeeRefund,
    sellerDelta: -transferReversal + applicationFeeRefund,
    platformDelta: -refund + transferReversal - applicationFeeRefund,
  };
}

/** Stripe's standard US card pricing, used by the fake in demo mode only. */
export function estimateStripeFee(total: number): number {
  return mulDivRound(total, 29, 1000) + 30;
}

export function formatMoney(minor: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() }).format(minor / 100);
}
