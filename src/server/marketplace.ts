import { randomBytes } from 'node:crypto';
import type { Config } from './config';
import { nowIso, type Db } from './db';
import {
  AmountError,
  assertMinorUnits,
  computePaymentBreakdown,
  computeRefundBreakdown,
  splitProportionally,
} from './fees';
import { Accounts, Ledger } from './ledger';
import type { AccountStatus, PaymentDetails, PaymentsProvider } from './payments/provider';

export class AppError extends Error {
  override name = 'AppError';
  constructor(readonly status: number, message: string, readonly code = 'bad_request') {
    super(message);
  }
}

export type OnboardingStatus = 'action_required' | 'pending' | 'active' | 'rejected';
export type PaymentStatus = 'pending' | 'succeeded' | 'partially_refunded' | 'refunded' | 'expired' | 'failed';

export interface Seller {
  id: string;
  slug: string;
  name: string;
  email: string;
  headline: string;
  stripeAccountId: string | null;
  onboardingStatus: OnboardingStatus;
  requirementsDue: number;
  createdAt: string;
}

export interface Payment {
  id: string;
  sellerId: string;
  checkoutSessionId: string | null;
  paymentIntentId: string | null;
  chargeId: string | null;
  amount: number;
  tip: number;
  total: number;
  applicationFee: number;
  stripeFee: number | null;
  currency: string;
  status: PaymentStatus;
  amountRefunded: number;
  disputed: boolean;
  /** Status of the latest dispute on this payment, if any. */
  disputeStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Refund {
  id: string;
  paymentId: string;
  amount: number;
  status: string;
  transferReversal: number | null;
  applicationFeeRefund: number | null;
  createdAt: string;
}

export interface Dispute {
  id: string;
  paymentId: string;
  amount: number;
  reason: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface Payout {
  id: string;
  sellerId: string;
  amount: number;
  currency: string;
  status: string;
  arrivalDate: string | null;
  createdAt: string;
}

/* Row types as stored in SQLite. */
interface SellerRow {
  id: string;
  slug: string;
  name: string;
  email: string;
  headline: string;
  stripe_account_id: string | null;
  onboarding_status: OnboardingStatus;
  requirements_due: number;
  created_at: string;
}
interface PaymentRow {
  id: string;
  seller_id: string;
  client_key: string | null;
  checkout_session_id: string | null;
  checkout_url: string | null;
  payment_intent_id: string | null;
  charge_id: string | null;
  amount: number;
  tip: number;
  total: number;
  application_fee: number;
  stripe_fee: number | null;
  currency: string;
  status: PaymentStatus;
  amount_refunded: number;
  disputed: number;
  dispute_status?: string | null;
  created_at: string;
  updated_at: string;
}
interface RefundRow {
  id: string;
  payment_id: string;
  amount: number;
  status: string;
  transfer_reversal: number | null;
  application_fee_refund: number | null;
  created_at: string;
}
interface DisputeRow {
  id: string;
  payment_id: string;
  amount: number;
  reason: string;
  status: string;
  created_at: string;
  updated_at: string;
}
interface PayoutRow {
  id: string;
  seller_id: string;
  amount: number;
  currency: string;
  status: string;
  arrival_date: string | null;
  created_at: string;
}

const toSeller = (r: SellerRow): Seller => ({
  id: r.id,
  slug: r.slug,
  name: r.name,
  email: r.email,
  headline: r.headline,
  stripeAccountId: r.stripe_account_id,
  onboardingStatus: r.onboarding_status,
  requirementsDue: Number(r.requirements_due),
  createdAt: r.created_at,
});
const toPayment = (r: PaymentRow): Payment => ({
  id: r.id,
  sellerId: r.seller_id,
  checkoutSessionId: r.checkout_session_id,
  paymentIntentId: r.payment_intent_id,
  chargeId: r.charge_id,
  amount: Number(r.amount),
  tip: Number(r.tip),
  total: Number(r.total),
  applicationFee: Number(r.application_fee),
  stripeFee: r.stripe_fee === null ? null : Number(r.stripe_fee),
  currency: r.currency,
  status: r.status,
  amountRefunded: Number(r.amount_refunded),
  disputed: Number(r.disputed) === 1,
  disputeStatus: r.dispute_status ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const toRefund = (r: RefundRow): Refund => ({
  id: r.id,
  paymentId: r.payment_id,
  amount: Number(r.amount),
  status: r.status,
  transferReversal: r.transfer_reversal === null ? null : Number(r.transfer_reversal),
  applicationFeeRefund: r.application_fee_refund === null ? null : Number(r.application_fee_refund),
  createdAt: r.created_at,
});
const toDispute = (r: DisputeRow): Dispute => ({
  id: r.id,
  paymentId: r.payment_id,
  amount: Number(r.amount),
  reason: r.reason,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const toPayout = (r: PayoutRow): Payout => ({
  id: r.id,
  sellerId: r.seller_id,
  amount: Number(r.amount),
  currency: r.currency,
  status: r.status,
  arrivalDate: r.arrival_date,
  createdAt: r.created_at,
});

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString('base64url')}`;
}

export function slugify(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || 'seller';
}

export function onboardingStatusFrom(status: AccountStatus): OnboardingStatus {
  if (status.transfers === 'active') return 'active';
  if (status.transfers === 'rejected' || status.transfers === 'unsupported') return 'rejected';
  if (status.requirementsDue.length > 0) return 'action_required';
  return 'pending';
}

function paymentStatusFor(total: number, refunded: number): PaymentStatus {
  if (refunded >= total) return 'refunded';
  if (refunded > 0) return 'partially_refunded';
  return 'succeeded';
}

const DISPUTE_STATUS =
  '(SELECT d.status FROM disputes d WHERE d.payment_id = p.id ORDER BY d.created_at DESC LIMIT 1) AS dispute_status';
const PAYOUT_RANK: Record<string, number> = { pending: 0, in_transit: 1, paid: 2, canceled: 3, failed: 3 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const iso = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString();

/**
 * The marketplace domain: sellers, payments, refunds, disputes, payouts and the
 * ledger postings for each. Routes call the request methods. Webhook handlers
 * call the sync methods, which always read the current state from the provider
 * and post ledger transactions keyed by Stripe object ids. That makes every
 * sync safe to repeat and safe to run in any order.
 */
export class Marketplace {
  readonly ledger: Ledger;

  constructor(readonly db: Db, readonly provider: PaymentsProvider, readonly config: Config) {
    this.ledger = new Ledger(db);
  }

  // ------------------------------------------------------------------ sellers

  async createSeller(input: { name?: unknown; email?: unknown; headline?: unknown }): Promise<Seller> {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const headline = typeof input.headline === 'string' ? input.headline.trim().slice(0, 140) : '';
    if (name.length < 2 || name.length > 80) throw new AppError(400, 'Name must be between 2 and 80 characters.');
    if (!EMAIL.test(email)) throw new AppError(400, 'A valid email is required.');

    const id = newId('sel');
    const base = slugify(name);
    let slug = base;
    for (let i = 2; this.db.get('SELECT 1 FROM sellers WHERE slug = ?', slug); i++) slug = `${base}-${i}`;
    this.db.run(
      'INSERT INTO sellers (id, slug, name, email, headline, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      slug,
      name,
      email,
      headline,
      nowIso(),
    );
    const accountId = await this.ensureAccount(id);
    // Pull the initial requirements so the dashboard can show what is due.
    await this.syncAccount(accountId);
    return this.seller(id);
  }

  /** Creates the connected account if the seller does not have one yet. Safe to retry. */
  async ensureAccount(sellerId: string): Promise<string> {
    const seller = this.seller(sellerId);
    if (seller.stripeAccountId) return seller.stripeAccountId;
    const { accountId } = await this.provider.createConnectedAccount(
      {
        sellerId,
        email: seller.email,
        displayName: seller.name,
        country: this.config.country,
        currency: this.config.currency,
      },
      `seller:${sellerId}:account`,
    );
    this.db.run('UPDATE sellers SET stripe_account_id = ? WHERE id = ?', accountId, sellerId);
    return accountId;
  }

  async onboardingLink(sellerId: string): Promise<{ url: string }> {
    const accountId = await this.ensureAccount(sellerId);
    const base = this.config.publicUrl;
    return this.provider.createOnboardingLink(accountId, {
      refreshUrl: `${base}/onboarding/refresh/${sellerId}`,
      returnUrl: `${base}/onboarding/return/${sellerId}`,
    });
  }

  /** Reads the account from the provider and stores the derived status. */
  async syncAccount(accountId: string): Promise<Seller | null> {
    const row = this.db.get<SellerRow>('SELECT * FROM sellers WHERE stripe_account_id = ?', accountId);
    if (!row) return null;
    const status = await this.provider.getAccountStatus(accountId);
    this.db.run(
      'UPDATE sellers SET onboarding_status = ?, requirements_due = ?, status_synced_at = ? WHERE id = ?',
      onboardingStatusFrom(status),
      status.requirementsDue.length,
      nowIso(),
      row.id,
    );
    return this.seller(row.id);
  }

  seller(id: string): Seller {
    const row = this.db.get<SellerRow>('SELECT * FROM sellers WHERE id = ?', id);
    if (!row) throw new AppError(404, 'Seller not found.', 'not_found');
    return toSeller(row);
  }

  sellerBySlug(slug: string): Seller {
    const row = this.db.get<SellerRow>('SELECT * FROM sellers WHERE slug = ?', slug);
    if (!row) throw new AppError(404, 'Seller not found.', 'not_found');
    return toSeller(row);
  }

  sellers(): Seller[] {
    return this.db.all<SellerRow>('SELECT * FROM sellers ORDER BY created_at').map(toSeller);
  }

  // ------------------------------------------------------------------ payments

  async createCheckout(input: {
    sellerSlug?: unknown;
    amount?: unknown;
    tip?: unknown;
    clientKey?: unknown;
  }): Promise<{ paymentId: string; url: string }> {
    if (typeof input.sellerSlug !== 'string') throw new AppError(400, 'sellerSlug is required.');
    const seller = this.sellerBySlug(input.sellerSlug);
    const clientKey = typeof input.clientKey === 'string' && input.clientKey.length <= 100 ? input.clientKey : null;

    // A double click or a retried request with the same key gets the same session.
    if (clientKey) {
      const existing = this.db.get<PaymentRow>('SELECT * FROM payments WHERE client_key = ?', clientKey);
      if (existing?.checkout_url && existing.status === 'pending') {
        return { paymentId: existing.id, url: existing.checkout_url };
      }
      if (existing) throw new AppError(409, 'This checkout was already used. Reload the page to start a new one.');
    }

    if (seller.onboardingStatus !== 'active' || !seller.stripeAccountId) {
      throw new AppError(
        409,
        `${seller.name} cannot accept payments until onboarding is complete.`,
        'seller_not_ready',
      );
    }

    let breakdown;
    try {
      breakdown = computePaymentBreakdown(input.amount as number, (input.tip ?? 0) as number, this.config.fee);
    } catch (err) {
      if (err instanceof AmountError) throw new AppError(400, err.message);
      throw err;
    }

    const paymentId = newId('pay');
    const now = nowIso();
    this.db.run(
      `INSERT INTO payments (id, seller_id, client_key, amount, tip, total, application_fee, currency, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      paymentId,
      seller.id,
      clientKey,
      breakdown.amount,
      breakdown.tip,
      breakdown.total,
      breakdown.applicationFee,
      this.config.currency,
      now,
      now,
    );

    const session = await this.provider.createCheckoutSession(
      {
        paymentId,
        sellerId: seller.id,
        destinationAccountId: seller.stripeAccountId,
        sellerName: seller.name,
        amount: breakdown.amount,
        tip: breakdown.tip,
        applicationFee: breakdown.applicationFee,
        currency: this.config.currency,
        successUrl: `${this.config.publicUrl}/pay/return?session_id={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${this.config.publicUrl}/s/${seller.slug}?canceled=1`,
      },
      `checkout:${paymentId}`,
    );
    this.db.run(
      'UPDATE payments SET checkout_session_id = ?, checkout_url = ?, updated_at = ? WHERE id = ?',
      session.id,
      session.url,
      nowIso(),
      paymentId,
    );
    return { paymentId, url: session.url };
  }

  payment(id: string): Payment {
    const row = this.db.get<PaymentRow>('SELECT * FROM payments WHERE id = ?', id);
    if (!row) throw new AppError(404, 'Payment not found.', 'not_found');
    return toPayment(row);
  }

  paymentBySession(sessionId: string): Payment {
    const row = this.db.get<PaymentRow>('SELECT * FROM payments WHERE checkout_session_id = ?', sessionId);
    if (!row) throw new AppError(404, 'Payment not found.', 'not_found');
    return toPayment(row);
  }

  private findPaymentRow(details: PaymentDetails, sessionId?: string): PaymentRow | undefined {
    return (
      this.db.get<PaymentRow>('SELECT * FROM payments WHERE payment_intent_id = ?', details.paymentIntentId) ??
      (details.metadata.payment_id
        ? this.db.get<PaymentRow>('SELECT * FROM payments WHERE id = ?', details.metadata.payment_id)
        : undefined) ??
      (sessionId
        ? this.db.get<PaymentRow>('SELECT * FROM payments WHERE checkout_session_id = ?', sessionId)
        : undefined)
    );
  }

  /**
   * Brings a payment up to date from the provider and posts its money movements:
   * the charge, Stripe's fee, the transfer to the seller and the application fee
   * back to the platform. Each posting is keyed by its Stripe object id.
   * Returns null when the PaymentIntent was not created by this app.
   */
  async syncPayment(paymentIntentId: string, sessionId?: string): Promise<Payment | null> {
    const d = await this.provider.getPaymentDetails(paymentIntentId);
    const row = this.findPaymentRow(d, sessionId);
    if (!row) return null;
    const seller = this.seller(row.seller_id);

    if (d.status !== 'succeeded') {
      this.db.run(
        'UPDATE payments SET payment_intent_id = ?, updated_at = ? WHERE id = ?',
        d.paymentIntentId,
        nowIso(),
        row.id,
      );
      return this.payment(row.id);
    }

    const { chargeId, transferId, transferAmount, applicationFeeId, applicationFeeAmount, destination } = d;
    if (!chargeId || !transferId || transferAmount === null || !applicationFeeId || applicationFeeAmount === null) {
      throw new Error(
        `PaymentIntent ${d.paymentIntentId} succeeded but its charge, transfer or fee is not available yet`,
      );
    }
    if (!destination || destination !== seller.stripeAccountId) {
      throw new Error(`PaymentIntent ${d.paymentIntentId} paid ${destination}, expected ${seller.stripeAccountId}`);
    }
    if (d.amount !== Number(row.total)) {
      throw new Error(
        `PaymentIntent ${d.paymentIntentId} amount ${d.amount} does not match payment total ${row.total}`,
      );
    }

    const sellerAccount = Accounts.seller(destination);
    const occurredAt = iso(d.created);
    const currency = d.currency;
    this.db.tx(() => {
      this.ledger.post({
        idempotencyKey: chargeId,
        refType: 'charge',
        refId: chargeId,
        description: `Card payment for ${row.id}`,
        currency,
        occurredAt,
        entries: [
          { account: Accounts.platform, amount: d.amount },
          { account: Accounts.buyers, amount: -d.amount },
        ],
      });
      if (d.stripeFee) {
        this.ledger.post({
          idempotencyKey: `${chargeId}:fee`,
          refType: 'stripe_fee',
          refId: chargeId,
          description: `Stripe processing fee for ${row.id}`,
          currency,
          occurredAt,
          entries: [
            { account: Accounts.stripeFees, amount: d.stripeFee },
            { account: Accounts.platform, amount: -d.stripeFee },
          ],
        });
      }
      this.ledger.post({
        idempotencyKey: transferId,
        refType: 'transfer',
        refId: transferId,
        description: `Transfer to ${seller.name}`,
        currency,
        occurredAt,
        entries: [
          { account: sellerAccount, amount: transferAmount },
          { account: Accounts.platform, amount: -transferAmount },
        ],
      });
      if (applicationFeeAmount > 0) {
        this.ledger.post({
          idempotencyKey: applicationFeeId,
          refType: 'application_fee',
          refId: applicationFeeId,
          description: `Platform fee on ${row.id}`,
          currency,
          occurredAt,
          entries: [
            { account: Accounts.platform, amount: applicationFeeAmount },
            { account: sellerAccount, amount: -applicationFeeAmount },
          ],
        });
      }
      // Status only moves forward. A refund that was processed first already
      // set amount_refunded, so the status is derived from amounts.
      const refunded = Math.max(Number(row.amount_refunded), d.amountRefunded);
      this.db.run(
        `UPDATE payments SET payment_intent_id = ?, charge_id = ?, stripe_fee = ?, application_fee = ?,
           amount_refunded = ?, status = ?, updated_at = ? WHERE id = ?`,
        d.paymentIntentId,
        chargeId,
        d.stripeFee,
        applicationFeeAmount,
        refunded,
        paymentStatusFor(Number(row.total), refunded),
        nowIso(),
        row.id,
      );
    });
    return this.payment(row.id);
  }

  /** Checkout Session expired or an async payment failed. Never overrides a success. */
  closeCheckoutSession(sessionId: string, status: 'expired' | 'failed'): Payment | null {
    const row = this.db.get<PaymentRow>('SELECT * FROM payments WHERE checkout_session_id = ?', sessionId);
    if (!row) return null;
    this.db.run(
      "UPDATE payments SET status = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
      status,
      nowIso(),
      row.id,
    );
    return this.payment(row.id);
  }

  // ------------------------------------------------------------------ refunds

  async requestRefund(paymentId: string, input: { amount?: unknown; clientKey?: unknown }): Promise<Refund> {
    const p = this.payment(paymentId);
    if (!p.paymentIntentId || (p.status !== 'succeeded' && p.status !== 'partially_refunded')) {
      throw new AppError(409, 'Only completed payments can be refunded.');
    }
    // Stripe rejects refunds on a disputed charge. The dispute decides where the money goes.
    const dispute = this.db.get<{ status: string }>(
      "SELECT status FROM disputes WHERE payment_id = ? AND status <> 'won' LIMIT 1",
      paymentId,
    );
    if (dispute) throw new AppError(409, 'This payment is disputed and cannot be refunded.', 'charge_disputed');
    const pending = Number(
      this.db.get<{ total: number | null }>(
        "SELECT SUM(amount) AS total FROM refunds WHERE payment_id = ? AND status IN ('pending', 'requires_action')",
        paymentId,
      )?.total ?? 0,
    );
    const refundable = p.total - p.amountRefunded - pending;
    const amount = input.amount === undefined || input.amount === null ? refundable : input.amount;
    try {
      assertMinorUnits(amount, 'amount');
    } catch (err) {
      throw new AppError(400, (err as Error).message);
    }
    if (amount <= 0) throw new AppError(400, 'Refund amount must be greater than zero.');
    if (amount > refundable) throw new AppError(400, `Refund amount exceeds the refundable amount (${refundable}).`);

    const count = Number(
      this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM refunds WHERE payment_id = ?', paymentId)?.n ?? 0,
    );
    const clientKey = typeof input.clientKey === 'string' && input.clientKey.length <= 100 ? input.clientKey : null;
    const key = clientKey ? `refund:${paymentId}:${clientKey}` : `refund:${paymentId}:${count + 1}:${amount}`;
    const refund = await this.provider.createRefund({ paymentIntentId: p.paymentIntentId, amount, paymentId }, key);

    // The row is a placeholder until the webhook confirms it. The ledger only
    // moves when Stripe says the refund succeeded.
    const now = nowIso();
    this.db.run(
      `INSERT INTO refunds (id, payment_id, amount, status, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      refund.id,
      paymentId,
      amount,
      now,
      now,
    );
    const row = this.db.get<RefundRow>('SELECT * FROM refunds WHERE id = ?', refund.id);
    return toRefund(row!);
  }

  /**
   * Reconciles every refund on a PaymentIntent with the provider. The fee refund
   * for newly succeeded refunds comes from Stripe's running total on the
   * application fee, so the ledger matches Stripe to the cent even if Stripe
   * rounds differently from our estimate.
   */
  async syncRefunds(paymentIntentId: string): Promise<Payment | null> {
    const payment = await this.syncPayment(paymentIntentId);
    if (!payment || payment.status === 'pending') return payment;
    const seller = this.seller(payment.sellerId);
    const sellerAccount = Accounts.seller(seller.stripeAccountId!);
    const details = await this.provider.getPaymentDetails(paymentIntentId);
    const refunds = await this.provider.listRefunds(paymentIntentId);

    this.db.tx(() => {
      const now = nowIso();
      for (const r of refunds) {
        this.db.run(
          `INSERT INTO refunds (id, payment_id, amount, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
          r.id,
          payment.id,
          r.amount,
          r.status,
          iso(r.created),
          now,
        );
      }

      const postedFeeRefunds = Number(
        this.db.get<{ total: number | null }>(
          'SELECT SUM(application_fee_refund) AS total FROM refunds WHERE payment_id = ? AND application_fee_refund IS NOT NULL',
          payment.id,
        )?.total ?? 0,
      );
      const fresh = refunds.filter((r) => r.status === 'succeeded' && !this.ledger.has(r.id));
      const feeDelta = Math.max(0, details.applicationFeeRefunded - postedFeeRefunds);
      const feeShares = splitProportionally(
        feeDelta,
        fresh.map((r) => r.amount),
      );

      let refundedSoFar = refunds
        .filter((r) => r.status === 'succeeded' && this.ledger.has(r.id))
        .reduce((s, r) => s + r.amount, 0);
      fresh.forEach((r, i) => {
        const reversal =
          r.transferReversalAmount ??
          computeRefundBreakdown({
            refund: r.amount,
            total: payment.total,
            transferAmount: details.transferAmount ?? payment.total,
            applicationFee: payment.applicationFee,
            alreadyRefunded: refundedSoFar,
          }).transferReversal;
        const feeRefund = feeShares[i] ?? 0;
        refundedSoFar += r.amount;
        this.ledger.post({
          idempotencyKey: r.id,
          refType: 'refund',
          refId: r.id,
          description: `Refund on ${payment.id}`,
          currency: payment.currency,
          occurredAt: iso(r.created),
          entries: [
            { account: Accounts.buyers, amount: r.amount },
            { account: Accounts.platform, amount: -r.amount + reversal - feeRefund },
            { account: sellerAccount, amount: -reversal + feeRefund },
          ],
        });
        this.db.run(
          'UPDATE refunds SET transfer_reversal = ?, application_fee_refund = ? WHERE id = ?',
          reversal,
          feeRefund,
          r.id,
        );
      });

      // A refund that failed after it was booked gets reversed, not deleted.
      for (const r of refunds) {
        if (
          (r.status === 'failed' || r.status === 'canceled') &&
          this.ledger.has(r.id) &&
          !this.ledger.has(`${r.id}:reversed`)
        ) {
          const original = this.ledger.findByKey(r.id)!;
          this.ledger.post({
            idempotencyKey: `${r.id}:reversed`,
            refType: 'refund_reversal',
            refId: r.id,
            description: `Refund ${r.status} on ${payment.id}`,
            currency: payment.currency,
            entries: original.entries.map((e) => ({ account: e.account, amount: -e.amount })),
          });
        }
      }

      const refunded = refunds.filter((r) => r.status === 'succeeded').reduce((s, r) => s + r.amount, 0);
      this.db.run(
        'UPDATE payments SET amount_refunded = ?, status = ?, updated_at = ? WHERE id = ?',
        refunded,
        paymentStatusFor(payment.total, refunded),
        nowIso(),
        payment.id,
      );
    });
    return this.payment(payment.id);
  }

  refundsFor(paymentId: string): Refund[] {
    return this.db
      .all<RefundRow>('SELECT * FROM refunds WHERE payment_id = ? ORDER BY created_at', paymentId)
      .map(toRefund);
  }

  // ------------------------------------------------------------------ disputes

  /**
   * Disputes on destination charges are paid from the platform balance. Each
   * dispute balance transaction (the withdrawal, and the reinstatement if the
   * platform wins) is posted once, keyed by its txn_ id.
   */
  async syncDispute(dispute: {
    id: string;
    paymentIntentId: string | null;
    amount: number;
    reason: string;
    status: string;
    created: number;
    balanceTransactions: Array<{ id: string; amount: number; fee: number }>;
  }): Promise<Dispute | null> {
    if (!dispute.paymentIntentId) return null;
    const payment = await this.syncPayment(dispute.paymentIntentId);
    if (!payment) return null;
    this.db.tx(() => {
      const now = nowIso();
      this.db.run(
        `INSERT INTO disputes (id, payment_id, amount, reason, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = CASE
             WHEN disputes.status IN ('won', 'lost') THEN disputes.status ELSE excluded.status END,
           amount = excluded.amount, updated_at = excluded.updated_at`,
        dispute.id,
        payment.id,
        dispute.amount,
        dispute.reason,
        dispute.status,
        iso(dispute.created),
        now,
      );
      this.db.run('UPDATE payments SET disputed = 1, updated_at = ? WHERE id = ?', now, payment.id);
      for (const bt of dispute.balanceTransactions) {
        const entries = [
          { account: Accounts.platform, amount: bt.amount - bt.fee },
          { account: Accounts.buyers, amount: -bt.amount },
          { account: Accounts.stripeFees, amount: bt.fee },
        ];
        this.ledger.post({
          idempotencyKey: bt.id,
          refType: bt.amount < 0 ? 'dispute_withdrawal' : 'dispute_reinstatement',
          refId: dispute.id,
          description: bt.amount < 0 ? `Dispute opened on ${payment.id}` : `Dispute won on ${payment.id}`,
          currency: payment.currency,
          entries,
        });
      }
    });
    return toDispute(this.db.get<DisputeRow>('SELECT * FROM disputes WHERE id = ?', dispute.id)!);
  }

  disputes(): Array<Dispute & { sellerName: string; currency: string }> {
    return this.db
      .all<DisputeRow & { seller_name: string; currency: string }>(
        `SELECT d.*, s.name AS seller_name, p.currency FROM disputes d
         JOIN payments p ON p.id = d.payment_id JOIN sellers s ON s.id = p.seller_id
         ORDER BY d.created_at DESC`,
      )
      .map((r) => ({ ...toDispute(r), sellerName: r.seller_name, currency: r.currency }));
  }

  // ------------------------------------------------------------------ payouts

  /**
   * Payouts belong to the connected account. The money leaves the seller's
   * Stripe balance when the payout is created (and comes back if it fails), so
   * that is when the ledger moves. Status never goes backwards.
   */
  syncPayout(
    payout: {
      id: string;
      amount: number;
      currency: string;
      status: string;
      arrivalDate: number | null;
      created: number;
    },
    accountId: string | null,
  ): Payout | null {
    if (!accountId) return null;
    const seller = this.db.get<SellerRow>('SELECT * FROM sellers WHERE stripe_account_id = ?', accountId);
    if (!seller) return null;
    const sellerAccount = Accounts.seller(accountId);
    this.db.tx(() => {
      const existing = this.db.get<PayoutRow>('SELECT * FROM payouts WHERE id = ?', payout.id);
      const now = nowIso();
      if (!existing) {
        this.db.run(
          `INSERT INTO payouts (id, seller_id, amount, currency, status, arrival_date, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          payout.id,
          seller.id,
          payout.amount,
          payout.currency,
          payout.status,
          payout.arrivalDate ? iso(payout.arrivalDate) : null,
          iso(payout.created),
          now,
        );
      } else if ((PAYOUT_RANK[payout.status] ?? 0) > (PAYOUT_RANK[existing.status] ?? 0)) {
        this.db.run('UPDATE payouts SET status = ?, updated_at = ? WHERE id = ?', payout.status, now, payout.id);
      }
      this.ledger.post({
        idempotencyKey: payout.id,
        refType: 'payout',
        refId: payout.id,
        description: `Payout to ${seller.name}`,
        currency: payout.currency,
        occurredAt: iso(payout.created),
        entries: [
          { account: Accounts.sellerBanks, amount: payout.amount },
          { account: sellerAccount, amount: -payout.amount },
        ],
      });
      if (payout.status === 'failed' || payout.status === 'canceled') {
        this.ledger.post({
          idempotencyKey: `${payout.id}:${payout.status}`,
          refType: 'payout_return',
          refId: payout.id,
          description: `Payout ${payout.status}, funds returned to ${seller.name}`,
          currency: payout.currency,
          entries: [
            { account: sellerAccount, amount: payout.amount },
            { account: Accounts.sellerBanks, amount: -payout.amount },
          ],
        });
      }
    });
    return toPayout(this.db.get<PayoutRow>('SELECT * FROM payouts WHERE id = ?', payout.id)!);
  }

  // ------------------------------------------------------------------ views

  async sellerDashboard(sellerId: string) {
    const seller = this.seller(sellerId);
    const payments = this.db
      .all<PaymentRow>(
        `SELECT p.*, ${DISPUTE_STATUS} FROM payments p
         WHERE p.seller_id = ? AND p.status <> 'pending' ORDER BY p.created_at DESC`,
        sellerId,
      )
      .map(toPayment)
      .map((p) => ({ ...p, refunds: this.refundsFor(p.id) }));
    const payouts = this.db
      .all<PayoutRow>('SELECT * FROM payouts WHERE seller_id = ? ORDER BY created_at DESC', sellerId)
      .map(toPayout);
    const ledgerBalance = seller.stripeAccountId ? this.ledger.balance(Accounts.seller(seller.stripeAccountId)) : 0;
    let stripeBalance: { available: number; pending: number } | null = null;
    let balanceError: string | null = null;
    if (seller.stripeAccountId) {
      try {
        stripeBalance = await this.provider.getBalance(seller.stripeAccountId, this.config.currency);
      } catch (err) {
        balanceError = (err as Error).message;
      }
    }
    const settled = payments.filter((p) => p.status !== 'expired' && p.status !== 'failed');
    const feeRefunds = settled.flatMap((p) => p.refunds).reduce((s, r) => s + (r.applicationFeeRefund ?? 0), 0);
    return {
      seller,
      ledgerBalance,
      stripeBalance,
      balanceError,
      totals: {
        gross: settled.reduce((s, p) => s + p.total, 0),
        tips: settled.reduce((s, p) => s + p.tip, 0),
        fees: settled.reduce((s, p) => s + p.applicationFee, 0) - feeRefunds,
        refunded: settled.reduce((s, p) => s + p.amountRefunded, 0),
        paidOut: payouts
          .filter((p) => p.status !== 'failed' && p.status !== 'canceled')
          .reduce((s, p) => s + p.amount, 0),
      },
      payments,
      payouts,
    };
  }

  adminPayments(limit = 100) {
    return this.db
      .all<PaymentRow & { seller_name: string }>(
        `SELECT p.*, s.name AS seller_name, ${DISPUTE_STATUS} FROM payments p JOIN sellers s ON s.id = p.seller_id
         ORDER BY p.created_at DESC LIMIT ?`,
        limit,
      )
      .map((r) => ({ ...toPayment(r), sellerName: r.seller_name, refunds: this.refundsFor(r.id) }));
  }

  summary() {
    const q = (sql: string) => Number(this.db.get<{ v: number | null }>(sql)?.v ?? 0);
    const settled = "status IN ('succeeded', 'partially_refunded', 'refunded')";
    return {
      currency: this.config.currency,
      sellers: q('SELECT COUNT(*) AS v FROM sellers'),
      activeSellers: q("SELECT COUNT(*) AS v FROM sellers WHERE onboarding_status = 'active'"),
      payments: q(`SELECT COUNT(*) AS v FROM payments WHERE ${settled}`),
      grossVolume: q(`SELECT SUM(total) AS v FROM payments WHERE ${settled}`),
      tips: q(`SELECT SUM(tip) AS v FROM payments WHERE ${settled}`),
      applicationFees:
        q(`SELECT SUM(application_fee) AS v FROM payments WHERE ${settled}`) -
        q("SELECT SUM(application_fee_refund) AS v FROM refunds WHERE status = 'succeeded'"),
      stripeFees: this.ledger.balance(Accounts.stripeFees),
      refunded: q(`SELECT SUM(amount_refunded) AS v FROM payments WHERE ${settled}`),
      openDisputes: q("SELECT COUNT(*) AS v FROM disputes WHERE status NOT IN ('won', 'lost')"),
      disputedAmount: q("SELECT SUM(amount) AS v FROM disputes WHERE status NOT IN ('won', 'lost')"),
      lostDisputes: q("SELECT SUM(amount) AS v FROM disputes WHERE status = 'lost'"),
      platformBalance: this.ledger.balance(Accounts.platform),
      sellerBalances: Number(
        this.db.get<{ v: number | null }>("SELECT SUM(amount) AS v FROM ledger_entries WHERE account LIKE 'seller:%'")
          ?.v ?? 0,
      ),
      paidOut: this.ledger.balance(Accounts.sellerBanks),
      trialBalance: this.ledger.trialBalance(),
    };
  }

  /** Compares each ledger balance with the provider's balance for the same Stripe account. */
  async reconciliation() {
    const rows: Array<{
      label: string;
      account: string;
      ledger: number;
      stripe: number | null;
      difference: number | null;
      error?: string;
    }> = [];
    const check = async (label: string, account: string, stripeAccountId: string | null) => {
      const ledger = this.ledger.balance(account);
      try {
        const b = await this.provider.getBalance(stripeAccountId, this.config.currency);
        const stripe = b.available + b.pending;
        rows.push({ label, account, ledger, stripe, difference: ledger - stripe });
      } catch (err) {
        rows.push({ label, account, ledger, stripe: null, difference: null, error: (err as Error).message });
      }
    };
    await check('Platform', Accounts.platform, null);
    for (const s of this.sellers()) {
      if (s.stripeAccountId) await check(s.name, Accounts.seller(s.stripeAccountId), s.stripeAccountId);
    }
    return { currency: this.config.currency, rows, matched: rows.every((r) => r.difference === 0) };
  }
}
