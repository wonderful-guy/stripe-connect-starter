import { describe, expect, it } from 'vitest';
import {
  AmountError,
  computePaymentBreakdown,
  computeRefundBreakdown,
  estimateStripeFee,
  mulDivRound,
  splitProportionally,
} from '../src/server/fees';

const fee = { bps: 1000, fixed: 0, onTips: false };

describe('payment fee math', () => {
  it('takes the fee from the base amount and leaves tips to the seller', () => {
    expect(computePaymentBreakdown(10000, 2000, fee)).toEqual({
      amount: 10000,
      tip: 2000,
      total: 12000,
      applicationFee: 1000,
      sellerNet: 11000,
    });
  });

  it('can charge the fee on tips too, plus a fixed part', () => {
    const b = computePaymentBreakdown(10000, 2000, { bps: 500, fixed: 30, onTips: true });
    expect(b.applicationFee).toBe(600 + 30);
    expect(b.sellerNet).toBe(12000 - 630);
  });

  it('rounds half up in integer math', () => {
    expect(mulDivRound(1005, 1000, 10000)).toBe(101); // 100.5 -> 101
    expect(mulDivRound(1004, 1000, 10000)).toBe(100); // 100.4 -> 100
    expect(computePaymentBreakdown(1005, 0, fee).applicationFee).toBe(101);
  });

  it('never takes the whole payment', () => {
    const b = computePaymentBreakdown(100, 0, { bps: 0, fixed: 500, onTips: false });
    expect(b.applicationFee).toBe(99);
    expect(b.sellerNet).toBe(1);
  });

  it('rejects floats, negatives, zero and amounts outside Stripe limits', () => {
    expect(() => computePaymentBreakdown(10.5, 0, fee)).toThrow(AmountError);
    expect(() => computePaymentBreakdown(1000, -1, fee)).toThrow(AmountError);
    expect(() => computePaymentBreakdown(0, 500, fee)).toThrow(AmountError);
    expect(() => computePaymentBreakdown(49, 0, fee)).toThrow(/at least 50/);
    expect(() => computePaymentBreakdown(99_999_999, 1, fee)).toThrow(/at most/);
    expect(() => computePaymentBreakdown(Number.NaN, 0, fee)).toThrow(AmountError);
  });

  it('estimates the Stripe fee the fake charges', () => {
    expect(estimateStripeFee(10000)).toBe(320);
    expect(estimateStripeFee(4600)).toBe(163);
  });
});

describe('refund math', () => {
  const base = { total: 12000, transferAmount: 12000, applicationFee: 1000 };

  it('reverses the transfer and refunds the fee in proportion', () => {
    const r = computeRefundBreakdown({ ...base, refund: 3000, alreadyRefunded: 0 });
    expect(r).toEqual({
      refund: 3000,
      transferReversal: 3000,
      applicationFeeRefund: 250,
      sellerDelta: -2750,
      platformDelta: -250,
    });
  });

  it('returns everything on a full refund', () => {
    const r = computeRefundBreakdown({ ...base, refund: 12000, alreadyRefunded: 0 });
    expect(r.transferReversal).toBe(12000);
    expect(r.applicationFeeRefund).toBe(1000);
    expect(r.sellerDelta + r.platformDelta).toBe(-12000);
  });

  it('adds partial refunds up to exactly the full fee, whatever the rounding', () => {
    const total = 1000;
    const applicationFee = 333;
    let refunded = 0;
    let feeBack = 0;
    for (const part of [1, 333, 7, 659]) {
      const r = computeRefundBreakdown({
        refund: part,
        total,
        transferAmount: total,
        applicationFee,
        alreadyRefunded: refunded,
      });
      refunded += part;
      feeBack += r.applicationFeeRefund;
    }
    expect(refunded).toBe(total);
    expect(feeBack).toBe(applicationFee);
  });

  it('refuses to refund more than what is left', () => {
    expect(() => computeRefundBreakdown({ ...base, refund: 2001, alreadyRefunded: 10000 })).toThrow(/exceeds/);
    expect(() => computeRefundBreakdown({ ...base, refund: 0, alreadyRefunded: 0 })).toThrow(AmountError);
  });
});

describe('splitProportionally', () => {
  it('always adds back to the total', () => {
    expect(splitProportionally(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitProportionally(250, [3000, 1000])).toEqual([188, 62]);
    expect(splitProportionally(7, [0, 0])).toEqual([0, 7]);
    expect(splitProportionally(0, [5, 5])).toEqual([0, 0]);
    expect(splitProportionally(5, [])).toEqual([]);
  });

  it('stays exact for amounts near the Stripe maximum', () => {
    const parts = splitProportionally(99_999_999, [99_999_998, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(99_999_999);
  });
});
