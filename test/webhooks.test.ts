import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Accounts } from '../src/server/ledger';
import { signPayload } from '../src/server/payments/signature';
import { onboardedSeller, sessionIdFromUrl, startDemoApp, type TestApp } from './helpers';

let app: TestApp;
beforeEach(async () => {
  app = await startDemoApp();
});
afterEach(async () => {
  await app.close();
});

async function postRaw(body: string, signature?: string) {
  const res = await fetch(`${app.url}/webhooks/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(signature ? { 'stripe-signature': signature } : {}) },
    body,
  });
  return {
    status: res.status,
    body: (await res.json()) as { received?: boolean; duplicate?: boolean; error?: string },
  };
}

function signedEvent(event: object) {
  const body = JSON.stringify({ object: 'event', livemode: false, ...event });
  return { body, signature: signPayload(body, app.ctx.fake!.webhookSecret) };
}

/** Onboards a seller and pays them. With hold, the payment events stay undelivered. */
async function paidPayment(amount = 10000, tip = 0, hold = false) {
  const seller = await onboardedSeller(app);
  if (hold) app.ctx.fake!.autoDeliver = false;
  const { url, paymentId } = await app.ctx.marketplace.createCheckout({ sellerSlug: seller.slug, amount, tip });
  const { paymentIntentId } = app.ctx.fake!.payCheckoutSession(sessionIdFromUrl(url));
  return { seller, paymentId, paymentIntentId };
}

const deliverAll = async (order: 'forward' | 'reverse') => {
  const fake = app.ctx.fake!;
  const events = fake.pendingEvents();
  for (const e of order === 'reverse' ? [...events].reverse() : events) await fake.deliver(e.id);
  await app.ctx.settle();
};

describe('webhook endpoint', () => {
  it('rejects a bad or missing signature with 400 and stores nothing', async () => {
    const { body } = signedEvent({ id: 'evt_bad', type: 'payment_intent.succeeded', created: 1, data: { object: {} } });
    expect((await postRaw(body)).status).toBe(400);
    expect((await postRaw(body, signPayload(body, 'whsec_wrong'))).status).toBe(400);
    expect(
      (await postRaw(body.replace('evt_bad', 'evt_evil'), signPayload(body, app.ctx.fake!.webhookSecret))).status,
    ).toBe(400);
    expect(app.ctx.inbox.list()).toHaveLength(0);
  });

  it('verifies against the raw bytes, so whitespace changes break the signature', async () => {
    const { body, signature } = signedEvent({
      id: 'evt_ws',
      type: 'unknown.type',
      created: 1,
      data: { object: { id: 'x' } },
    });
    const reformatted = JSON.stringify(JSON.parse(body), null, 2);
    expect((await postRaw(reformatted, signature)).status).toBe(400);
    expect((await postRaw(body, signature)).status).toBe(200);
  });

  it('dedupes redelivered events by event id', async () => {
    const { paymentId } = await paidPayment();
    await app.ctx.settle();
    const txCount = app.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ledger_transactions')!.n;
    const delivered = app.ctx.fake!.events().find((e) => e.type === 'checkout.session.completed')!;

    const again = await postRaw(delivered.payload, signPayload(delivered.payload, app.ctx.fake!.webhookSecret));
    expect(again).toEqual({ status: 200, body: { received: true, duplicate: true } });
    await app.ctx.settle();

    expect(app.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ledger_transactions')!.n).toBe(txCount);
    expect(
      app.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM webhook_events WHERE id = ?', delivered.id)!.n,
    ).toBe(1);
    expect(app.ctx.marketplace.payment(paymentId).status).toBe('succeeded');
  });

  it('answers 200 before processing, then retries a failing event with backoff', async () => {
    const { body, signature } = signedEvent({
      id: 'evt_retry',
      type: 'payment_intent.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: 'pi_does_not_exist' } },
    });
    const res = await postRaw(body, signature);
    expect(res.status).toBe(200);
    await app.ctx.settle();
    const row = app.ctx.inbox.list().find((r) => r.id === 'evt_retry')!;
    expect(row.status).toBe('failed'); // gave up after the max attempts (no delay in tests)
    expect(row.attempts).toBe(8);
    expect(row.last_error).toMatch(/No such payment_intent/);
  });

  it('recovers when a transient provider error clears on retry', async () => {
    const { paymentId } = await paidPayment(10000, 0, true);
    const original = app.ctx.fake!.getPaymentDetails.bind(app.ctx.fake!);
    const spy = vi.spyOn(app.ctx.fake!, 'getPaymentDetails').mockRejectedValueOnce(new Error('ECONNRESET'));
    spy.mockImplementation(original);
    await deliverAll('forward');
    expect(app.ctx.marketplace.payment(paymentId).status).toBe('succeeded');
    expect(app.ctx.inbox.list().every((r) => r.status === 'processed' || r.status === 'ignored')).toBe(true);
  });

  it('marks unknown event types as ignored', async () => {
    const { body, signature } = signedEvent({
      id: 'evt_unknown',
      type: 'customer.created',
      created: 1,
      data: { object: { id: 'cus_1' } },
    });
    await postRaw(body, signature);
    await app.ctx.settle();
    expect(app.ctx.inbox.list()[0]).toMatchObject({ id: 'evt_unknown', status: 'ignored' });
  });
});

describe('out of order delivery', () => {
  it('handles refund events that arrive before the payment events', async () => {
    const { paymentId, paymentIntentId, seller } = await paidPayment(10000, 2000, true);
    await app.ctx.fake!.createRefund({ paymentIntentId, amount: 6000, paymentId }, 'k1');
    await deliverAll('reverse');

    const p = app.ctx.marketplace.payment(paymentId);
    expect(p).toMatchObject({ status: 'partially_refunded', amountRefunded: 6000 });
    // 12000 paid, fee 1000. Half refunded: seller gives back 6000, gets 500 of the fee.
    expect(app.ctx.marketplace.ledger.balance(Accounts.seller(seller.accountId))).toBe(11000 - 6000 + 500);
    expect((await app.ctx.marketplace.reconciliation()).matched).toBe(true);
  });

  it('handles a dispute that arrives before the payment events', async () => {
    const { paymentId, paymentIntentId } = await paidPayment(3000, 0, true);
    app.ctx.fake!.createDispute(paymentIntentId);
    await deliverAll('reverse');
    expect(app.ctx.marketplace.payment(paymentId)).toMatchObject({ status: 'succeeded', disputed: true });
    expect(app.ctx.marketplace.disputes()).toHaveLength(1);
    expect((await app.ctx.marketplace.reconciliation()).matched).toBe(true);
  });

  it('keeps a payout paid when payout.created arrives after payout.paid', async () => {
    const { seller } = await paidPayment(5000);
    await app.ctx.settle();
    app.ctx.fake!.autoDeliver = false;
    const payout = app.ctx.fake!.createPayout(seller.accountId);
    app.ctx.fake!.settlePayout(payout.id, 'paid');
    await deliverAll('reverse');
    const dash = await app.ctx.marketplace.sellerDashboard(seller.id);
    expect(dash.payouts).toHaveLength(1);
    expect(dash.payouts[0]).toMatchObject({ id: payout.id, status: 'paid' });
    expect(app.ctx.marketplace.ledger.balance(Accounts.sellerBanks)).toBe(payout.amount);
  });

  it('returns funds to the seller when a payout fails', async () => {
    const { seller } = await paidPayment(5000);
    await app.ctx.settle();
    const payout = app.ctx.fake!.createPayout(seller.accountId);
    app.ctx.fake!.settlePayout(payout.id, 'failed');
    await app.ctx.settle();
    expect(app.ctx.marketplace.ledger.balance(Accounts.sellerBanks)).toBe(0);
    expect(app.ctx.marketplace.ledger.balance(Accounts.seller(seller.accountId))).toBe(4500);
    expect((await app.ctx.marketplace.reconciliation()).matched).toBe(true);
  });

  it('ends on the latest account state even if account.updated events arrive reversed', async () => {
    const seller = await onboardedSeller(app);
    app.ctx.fake!.autoDeliver = false;
    app.ctx.fake!.restrictAccount(seller.accountId);
    app.ctx.fake!.completeOnboarding(seller.accountId);
    await deliverAll('reverse');
    expect(app.ctx.marketplace.seller(seller.id).onboardingStatus).toBe('active');
  });

  it('marks the seller as needing action when new requirements come due', async () => {
    const seller = await onboardedSeller(app);
    app.ctx.fake!.restrictAccount(seller.accountId, 'Updated ID document');
    await app.ctx.settle();
    expect(app.ctx.marketplace.seller(seller.id)).toMatchObject({
      onboardingStatus: 'action_required',
      requirementsDue: 1,
    });
  });
});
