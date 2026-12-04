import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Accounts } from '../src/server/ledger';
import { onboardedSeller, sessionIdFromUrl, startDemoApp, type TestApp } from './helpers';

interface SellerDashboard {
  seller: { onboardingStatus: string; requirementsDue: number; stripeAccountId: string };
  ledgerBalance: number;
  stripeBalance: { available: number; pending: number };
  payments: Array<{ id: string; status: string; total: number; applicationFee: number; amountRefunded: number }>;
  payouts: Array<{ id: string; status: string; amount: number }>;
}

interface PaymentView {
  id: string;
  status: string;
  total: number;
  tip: number;
  applicationFee: number;
  stripeFee: number | null;
  amountRefunded: number;
  disputed: boolean;
}

let app: TestApp;
beforeEach(async () => {
  app = await startDemoApp();
});
afterEach(async () => {
  await app.close();
});

async function payThroughCheckout(slug: string, amount: number, tip: number) {
  const created = await app.api<{ paymentId: string; url: string }>('/api/checkout', {
    body: { sellerSlug: slug, amount, tip },
  });
  expect(created.status).toBe(201);
  const sessionId = sessionIdFromUrl(created.body.url);
  const pay = await app.api<{ redirectUrl: string }>(`/api/demo/checkout/${sessionId}/pay`, { method: 'POST' });
  expect(pay.status).toBe(200);
  return { ...created.body, sessionId, redirectUrl: pay.body.redirectUrl };
}

describe('demo mode end to end over HTTP', () => {
  it('reports health and mode', async () => {
    const res = await app.api<{ ok: boolean; mode: string; provider: string }>('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, mode: 'demo', provider: 'fake' });
  });

  it('onboards a seller and takes the status from account.updated', async () => {
    const created = await app.api<{
      id: string;
      stripeAccountId: string;
      onboardingStatus: string;
      requirementsDue: number;
    }>('/api/sellers', {
      body: { name: 'Maya Chen', email: 'maya@example.com', headline: 'Dog walking' },
    });
    expect(created.status).toBe(201);
    expect(created.body.stripeAccountId).toMatch(/^acct_/);
    expect(created.body.onboardingStatus).toBe('action_required');
    expect(created.body.requirementsDue).toBeGreaterThan(0);

    const link = await app.api<{ url: string }>(`/api/sellers/${created.body.id}/onboarding-link`, { method: 'POST' });
    expect(link.body.url).toContain(`/demo/onboarding/${created.body.stripeAccountId}`);

    // Completing the hosted form only emits account.updated. The status changes
    // when the webhook is processed, not when the seller returns.
    await app.api(`/api/demo/accounts/${created.body.stripeAccountId}/complete`, { method: 'POST' });
    await app.ctx.settle();
    const dash = await app.api<SellerDashboard>(`/api/sellers/${created.body.id}`);
    expect(dash.body.seller.onboardingStatus).toBe('active');
    expect(dash.body.seller.requirementsDue).toBe(0);
  });

  it('refuses checkout for a seller who has not finished onboarding', async () => {
    const created = await app.api<{ slug: string }>('/api/sellers', {
      body: { name: 'Not Ready', email: 'nr@example.com' },
    });
    const res = await app.api<{ error: string }>('/api/checkout', {
      body: { sellerSlug: created.body.slug, amount: 1000 },
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('seller_not_ready');
  });

  it('confirms a payment only after the webhook, never from the redirect', async () => {
    const seller = await onboardedSeller(app);
    app.ctx.fake!.autoDeliver = false;
    const { sessionId, redirectUrl } = await payThroughCheckout(seller.slug, 4000, 600);
    expect(redirectUrl).toContain(`session_id=${sessionId}`);

    const before = await app.api<PaymentView>(`/api/checkout-sessions/${sessionId}`);
    expect(before.body.status).toBe('pending');

    for (const e of app.ctx.fake!.pendingEvents()) await app.ctx.fake!.deliver(e.id);
    await app.ctx.settle();
    const after = await app.api<PaymentView>(`/api/checkout-sessions/${sessionId}`);
    expect(after.body).toMatchObject({ status: 'succeeded', total: 4600, tip: 600, applicationFee: 400 });
    expect(after.body.stripeFee).toBe(163); // 2.9% of 4600 rounded, plus 30
  });

  it('runs onboard, pay, webhook, refund and payout with a balanced ledger that matches Stripe', async () => {
    const seller = await onboardedSeller(app, 'Leo Park');
    const { paymentId } = await payThroughCheckout(seller.slug, 10000, 2000);
    await app.ctx.settle();

    // 12000 total, fee 10% of the 10000 base (tips are fee free) = 1000.
    let dash = await app.api<SellerDashboard>(`/api/sellers/${seller.id}`);
    expect(dash.body.payments[0]).toMatchObject({
      id: paymentId,
      status: 'succeeded',
      total: 12000,
      applicationFee: 1000,
    });
    expect(dash.body.ledgerBalance).toBe(11000);
    expect(dash.body.stripeBalance.available).toBe(11000);

    const refund = await app.api<{ id: string; status: string }>(`/api/payments/${paymentId}/refunds`, {
      body: { amount: 3000 },
    });
    expect(refund.status).toBe(201);
    expect(refund.body.id).toMatch(/^re_/);
    await app.ctx.settle();

    // Refund 3000 of 12000 = 25%: seller gives back 3000, gets 250 of the fee back.
    dash = await app.api<SellerDashboard>(`/api/sellers/${seller.id}`);
    expect(dash.body.payments[0]).toMatchObject({ status: 'partially_refunded', amountRefunded: 3000 });
    expect(dash.body.ledgerBalance).toBe(11000 - 3000 + 250);

    const payout = await app.api<{ message: string }>('/api/demo/simulate/payout-paid', { method: 'POST' });
    expect(payout.status).toBe(200);
    dash = await app.api<SellerDashboard>(`/api/sellers/${seller.id}`);
    expect(dash.body.payouts[0]).toMatchObject({ status: 'paid', amount: 8250 });
    expect(dash.body.ledgerBalance).toBe(0);

    const recon = await app.api<{ matched: boolean; rows: Array<{ ledger: number; stripe: number }> }>(
      '/api/admin/reconciliation',
    );
    expect(recon.body.matched).toBe(true);

    const ledger = await app.api<{ trialBalance: number }>('/api/admin/ledger');
    expect(ledger.body.trialBalance).toBe(0);
    expect(app.ctx.marketplace.ledger.balance(Accounts.sellerBanks)).toBe(8250);
  });

  it('refunds the rest in full and blocks refunding more than was paid', async () => {
    const seller = await onboardedSeller(app);
    const { paymentId } = await payThroughCheckout(seller.slug, 5000, 0);
    await app.ctx.settle();

    const tooMuch = await app.api<{ message: string }>(`/api/payments/${paymentId}/refunds`, {
      body: { amount: 5001 },
    });
    expect(tooMuch.status).toBe(400);

    await app.api(`/api/payments/${paymentId}/refunds`, { body: { amount: 1000 } });
    await app.api(`/api/payments/${paymentId}/refunds`, { body: {} }); // the remaining 4000
    await app.ctx.settle();
    const p = app.ctx.marketplace.payment(paymentId);
    expect(p).toMatchObject({ status: 'refunded', amountRefunded: 5000 });
    // A full refund returns the whole fee and the whole transfer.
    expect(app.ctx.marketplace.ledger.balance(Accounts.seller(seller.accountId))).toBe(0);
    expect(app.ctx.marketplace.ledger.balance(Accounts.platform)).toBe(-175); // Stripe keeps its fee (2.9% + 30)

    const again = await app.api(`/api/payments/${paymentId}/refunds`, { body: { amount: 1 } });
    expect(again.status).toBe(409);
  });

  it('lists disputes and books the withdrawal and dispute fee against the platform', async () => {
    const seller = await onboardedSeller(app);
    const { paymentId } = await payThroughCheckout(seller.slug, 2000, 0);
    await app.ctx.settle();
    const platformBefore = app.ctx.marketplace.ledger.balance(Accounts.platform);

    const res = await app.api('/api/demo/simulate/dispute-created', { method: 'POST' });
    expect(res.status).toBe(200);
    const disputes = await app.api<Array<{ paymentId: string; status: string; amount: number }>>('/api/admin/disputes');
    expect(disputes.body).toHaveLength(1);
    expect(disputes.body[0]).toMatchObject({ paymentId, status: 'needs_response', amount: 2000 });
    expect(app.ctx.marketplace.ledger.balance(Accounts.platform)).toBe(platformBefore - 2000 - 1500);

    const refund = await app.api<{ error: string }>(`/api/payments/${paymentId}/refunds`, { body: { amount: 100 } });
    expect(refund.status).toBe(409);
    expect(refund.body.error).toBe('charge_disputed');

    await app.api('/api/demo/simulate/dispute-won', { method: 'POST' });
    const after = await app.api<Array<{ status: string }>>('/api/admin/disputes');
    expect(after.body[0]?.status).toBe('won');
    expect(app.ctx.marketplace.ledger.balance(Accounts.platform)).toBe(platformBefore - 1500);
    expect((await app.api<{ matched: boolean }>('/api/admin/reconciliation')).body.matched).toBe(true);
  });

  it('returns the same checkout for a repeated client key', async () => {
    const seller = await onboardedSeller(app);
    const body = { sellerSlug: seller.slug, amount: 2500, tip: 0, clientKey: 'form-123' };
    const a = await app.api<{ paymentId: string; url: string }>('/api/checkout', { body });
    const b = await app.api<{ paymentId: string; url: string }>('/api/checkout', { body });
    expect(b.body).toEqual(a.body);
    expect(app.ctx.marketplace.adminPayments()).toHaveLength(1);
  });

  it('validates amounts as integer minor units', async () => {
    const seller = await onboardedSeller(app);
    for (const amount of [10.5, -100, 0, '1000', 20]) {
      const res = await app.api('/api/checkout', { body: { sellerSlug: seller.slug, amount, tip: 0 } });
      expect(res.status).toBe(400);
    }
  });

  it('reports summary totals for the admin page', async () => {
    const seller = await onboardedSeller(app);
    await payThroughCheckout(seller.slug, 3000, 500);
    await payThroughCheckout(seller.slug, 7000, 0);
    await app.ctx.settle();
    const s = await app.api<Record<string, number>>('/api/admin/summary');
    expect(s.body).toMatchObject({
      payments: 2,
      grossVolume: 10500,
      tips: 500,
      applicationFees: 1000,
      trialBalance: 0,
    });
    expect(s.body.stripeFees).toBe(132 + 233); // 2.9% + 30 on 3500 and on 7000
  });

  it('seeds demo data through the real flow and reconciles', async () => {
    const { seedDemoData } = await import('../src/server/seed');
    expect(await seedDemoData(app.ctx)).toBe(true);
    expect(await seedDemoData(app.ctx)).toBe(false);
    const recon = await app.api<{ matched: boolean }>('/api/admin/reconciliation');
    expect(recon.body.matched).toBe(true);
    const s = app.ctx.marketplace.summary();
    expect(s.sellers).toBe(3);
    expect(s.activeSellers).toBe(2);
    expect(s.payments).toBe(6);
    expect(s.openDisputes).toBe(0);
    expect(app.ctx.marketplace.disputes()[0]?.status).toBe('won');
    expect(s.trialBalance).toBe(0);
  });
});
