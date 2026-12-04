import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { AppError, type Marketplace } from './marketplace';
import type { FakeStripe } from './payments/fake-stripe';

/**
 * Routes that only exist in demo mode: the fake hosted pages (checkout and
 * onboarding) and the "simulate an event" buttons. None of this is mounted
 * when a real Stripe key is configured.
 */
export function demoRoutes(deps: { fake: FakeStripe; marketplace: Marketplace; settle: () => Promise<void> }): Router {
  const { fake, marketplace: m, settle } = deps;
  const r = Router();

  const sellerByAccount = (accountId: string) => m.sellers().find((s) => s.stripeAccountId === accountId);

  r.get('/api/demo/checkout/:id', (req, res) => {
    const s = fake.getCheckoutSession(String(req.params.id));
    const seller = sellerByAccount(s.payment_intent_data.transfer_data.destination);
    res.json({
      id: s.id,
      status: s.status,
      amountTotal: s.amount_total,
      currency: s.currency,
      lineItems: s.line_items,
      sellerName: seller?.name ?? 'Seller',
      cancelUrl: s.cancel_url,
    });
  });

  r.post('/api/demo/checkout/:id/pay', (req, res) => {
    const { redirectUrl } = fake.payCheckoutSession(String(req.params.id));
    // The redirect races the webhook on purpose, like real Stripe. The success
    // page must wait for the webhook before it says "paid".
    res.json({ redirectUrl });
  });

  r.get('/api/demo/accounts/:id', (req, res) => {
    const a = fake.getAccount(String(req.params.id));
    res.json({
      id: a.id,
      displayName: a.display_name,
      email: a.email,
      transfers: a.transfers,
      requirements: a.requirements,
    });
  });

  r.post('/api/demo/accounts/:id/complete', (req, res) => {
    fake.completeOnboarding(String(req.params.id));
    res.json({ ok: true });
  });

  r.get('/api/demo/events', (_req, res) => {
    const inbox = new Map(
      m.db
        .all<{ id: string; status: string; attempts: number }>('SELECT id, status, attempts FROM webhook_events')
        .map((row) => [row.id, row]),
    );
    res.json(
      fake.events(30).map((e) => ({
        id: e.id,
        type: e.type,
        created: e.created,
        account: e.account,
        delivery: e.delivery,
        inbox: inbox.get(e.id) ?? null,
      })),
    );
  });

  r.post('/api/demo/events/:id/resend', async (req, res) => {
    await fake.deliver(String(req.params.id));
    await settle();
    res.json({ ok: true });
  });

  r.post('/api/demo/simulate/:kind', async (req, res) => {
    const kind = String(req.params.kind);
    let message: string;

    switch (kind) {
      case 'payment-succeeded': {
        let session = fake.openCheckoutSessions().at(-1);
        if (!session) {
          const active = m.sellers().filter((s) => s.onboardingStatus === 'active');
          const seller = active[randomInt(active.length || 1)];
          if (!seller) throw new AppError(409, 'No seller has finished onboarding yet.');
          const amount = randomInt(15, 120) * 100;
          const { url } = await m.createCheckout({ sellerSlug: seller.slug, amount, tip: Math.round(amount * 0.15) });
          session = fake.getCheckoutSession(url.split('/').pop()!);
        }
        fake.payCheckoutSession(session.id);
        message = `Paid checkout session ${session.id}.`;
        break;
      }
      case 'dispute-created': {
        const disputed = new Set(fake.disputes().map((d) => d.payment_intent));
        const candidate = m
          .adminPayments()
          .find((p) => p.paymentIntentId && p.status === 'succeeded' && !disputed.has(p.paymentIntentId));
        if (!candidate?.paymentIntentId) throw new AppError(409, 'No undisputed, unrefunded payment to dispute.');
        const d = fake.createDispute(candidate.paymentIntentId);
        message = `Opened dispute ${d.id} on ${candidate.id}.`;
        break;
      }
      case 'dispute-won':
      case 'dispute-lost': {
        const open = fake
          .disputes()
          .filter((d) => d.status !== 'won' && d.status !== 'lost')
          .at(-1);
        if (!open) throw new AppError(409, 'There is no open dispute.');
        fake.closeDispute(open.id, kind === 'dispute-won' ? 'won' : 'lost');
        message = `Closed dispute ${open.id} as ${kind === 'dispute-won' ? 'won' : 'lost'}.`;
        break;
      }
      case 'payout-paid': {
        const withBalance = await Promise.all(
          m
            .sellers()
            .filter((s) => s.stripeAccountId)
            .map(async (s) => ({ s, bal: (await fake.getBalance(s.stripeAccountId)).available })),
        );
        const target = withBalance.filter((x) => x.bal > 0).sort((a, b) => b.bal - a.bal)[0];
        if (!target) throw new AppError(409, 'No seller has a positive balance to pay out.');
        const payout = fake.createPayout(target.s.stripeAccountId!);
        fake.settlePayout(payout.id, 'paid');
        message = `Paid out ${payout.amount} to ${target.s.name}.`;
        break;
      }
      case 'requirements-due': {
        const seller = m.sellers().find((s) => s.onboardingStatus === 'active');
        if (!seller?.stripeAccountId) throw new AppError(409, 'No active seller to restrict.');
        fake.restrictAccount(seller.stripeAccountId);
        message = `New requirement due for ${seller.name}.`;
        break;
      }
      case 'duplicate': {
        const last = fake.events(30).find((e) => e.delivery.status === 'delivered');
        if (!last) throw new AppError(409, 'No delivered event to resend.');
        await fake.deliver(last.id);
        message = `Re-sent ${last.type} (${last.id}). The inbox should ignore it.`;
        break;
      }
      default:
        throw new AppError(404, `Unknown simulation "${kind}".`, 'not_found');
    }

    await settle();
    res.json({ ok: true, message });
  });

  return r;
}
