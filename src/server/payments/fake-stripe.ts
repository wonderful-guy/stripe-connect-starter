import { randomBytes } from 'node:crypto';
import type { Db } from '../db';
import { computeRefundBreakdown, estimateStripeFee, MIN_TOTAL } from '../fees';
import {
  type AccountStatus,
  type Balance,
  type CreateAccountInput,
  type CreateCheckoutInput,
  type PaymentDetails,
  type PaymentsProvider,
  type ProviderEvent,
  type RefundDetails,
  WebhookSignatureError,
} from './provider';
import { signPayload, verifySignature } from './signature';

/**
 * A small in-process Stripe for demo mode. It implements only what this app
 * uses: v2 accounts with the recipient configuration, account links, Checkout
 * Sessions with destination charges and application fees, refunds with
 * transfer reversal and fee refund, disputes, payouts and balances.
 *
 * It keeps its own state (in SQLite, separate from the app tables), moves
 * money between its own balances, and sends Stripe-shaped events to the app's
 * webhook endpoint over HTTP, signed exactly like Stripe signs them. So the
 * app code path is the same as in test mode, and the reconciliation page can
 * compare the app's ledger against an independent source of truth.
 */

export class FakeStripeError extends Error {
  override name = 'FakeStripeError';
  constructor(message: string, readonly statusCode = 400, readonly code = 'invalid_request_error') {
    super(message);
  }
}

interface FakeAccount {
  id: string;
  email: string;
  display_name: string;
  country: string;
  metadata: Record<string, string>;
  transfers: AccountStatus['transfers'];
  requirements: string[];
  created: number;
}

interface FakeSession {
  id: string;
  object: 'checkout.session';
  status: 'open' | 'complete' | 'expired';
  payment_status: 'unpaid' | 'paid';
  url: string;
  amount_total: number;
  currency: string;
  client_reference_id: string;
  metadata: Record<string, string>;
  payment_intent: string | null;
  success_url: string;
  cancel_url: string;
  line_items: Array<{ name: string; amount: number }>;
  payment_intent_data: { application_fee_amount: number; transfer_data: { destination: string } };
  created: number;
}

interface FakePaymentIntent {
  id: string;
  amount: number;
  currency: string;
  status: PaymentDetails['status'];
  metadata: Record<string, string>;
  charge: string;
  transfer: string;
  application_fee: string;
  destination: string;
  created: number;
}

interface FakeCharge {
  id: string;
  payment_intent: string;
  amount: number;
  stripe_fee: number;
  balance_transaction: string;
  amount_refunded: number;
  created: number;
}

interface FakeTransfer {
  id: string;
  amount: number;
  destination: string;
  amount_reversed: number;
}

interface FakeApplicationFee {
  id: string;
  amount: number;
  amount_refunded: number;
  account: string;
}

interface FakeRefund {
  id: string;
  object: 'refund';
  amount: number;
  charge: string;
  payment_intent: string;
  status: RefundDetails['status'];
  transfer_reversal_amount: number;
  application_fee_refund: number;
  metadata: Record<string, string>;
  created: number;
}

interface FakeDispute {
  id: string;
  object: 'dispute';
  amount: number;
  currency: string;
  charge: string;
  payment_intent: string;
  reason: string;
  status: 'needs_response' | 'under_review' | 'won' | 'lost';
  balance_transactions: Array<{ id: string; amount: number; fee: number; net: number; type: string }>;
  created: number;
}

interface FakePayout {
  id: string;
  object: 'payout';
  amount: number;
  currency: string;
  status: 'pending' | 'in_transit' | 'paid' | 'failed' | 'canceled';
  arrival_date: number;
  created: number;
  account: string;
}

export interface FakeEventRecord {
  id: string;
  type: string;
  created: number;
  account: string | null;
  payload: string;
  delivery: { status: 'pending' | 'delivered' | 'failed'; attempts: number; lastStatus: number | null };
}

interface Stored {
  account: FakeAccount;
  checkout_session: FakeSession;
  payment_intent: FakePaymentIntent;
  charge: FakeCharge;
  transfer: FakeTransfer;
  application_fee: FakeApplicationFee;
  refund: FakeRefund;
  dispute: FakeDispute;
  payout: FakePayout;
  event: FakeEventRecord;
  idempotency: { id: string; result: unknown };
  balance: { id: string; available: number };
}

const DISPUTE_FEE = 1500;
const API_VERSION = '2026-11-18.endive';

export interface FakeStripeOptions {
  publicUrl: string;
  currency: string;
  /** Send events as soon as they happen. Tests turn this off to control ordering. */
  autoDeliver?: boolean;
}

export class FakeStripe implements PaymentsProvider {
  readonly kind = 'fake' as const;
  readonly webhookSecret: string;
  private endpoint: string | null = null;
  private inFlight = new Set<Promise<void>>();
  autoDeliver: boolean;

  constructor(private readonly db: Db, private readonly options: FakeStripeOptions) {
    this.autoDeliver = options.autoDeliver ?? true;
    // One signing secret per database, like one per webhook endpoint in Stripe.
    const row = db.get<{ value: string }>("SELECT value FROM fake_stripe_meta WHERE key = 'webhook_secret'");
    if (row) {
      this.webhookSecret = row.value;
    } else {
      this.webhookSecret = `whsec_demo_${randomBytes(24).toString('hex')}`;
      db.run("INSERT INTO fake_stripe_meta (key, value) VALUES ('webhook_secret', ?)", this.webhookSecret);
    }
  }

  setWebhookEndpoint(url: string | null): void {
    this.endpoint = url;
  }

  // ---------------------------------------------------------------- storage

  private id(prefix: string): string {
    const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    const bytes = randomBytes(24);
    let out = '';
    for (const b of bytes) out += alphabet[b % alphabet.length];
    return `${prefix}_${out}`;
  }

  private now(): number {
    return Math.floor(Date.now() / 1000);
  }

  private load<K extends keyof Stored>(type: K, id: string): Stored[K] | undefined {
    const row = this.db.get<{ data: string }>(
      'SELECT data FROM fake_stripe_objects WHERE id = ? AND type = ?',
      id,
      type,
    );
    return row ? (JSON.parse(row.data) as Stored[K]) : undefined;
  }

  private must<K extends keyof Stored>(type: K, id: string): Stored[K] {
    const obj = this.load(type, id);
    if (!obj) throw new FakeStripeError(`No such ${type}: '${id}'`, 404, 'resource_missing');
    return obj;
  }

  private save<K extends keyof Stored>(type: K, obj: Stored[K]): void {
    this.db.run(
      `INSERT INTO fake_stripe_objects (id, type, data, seq)
       VALUES (?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM fake_stripe_objects))
       ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
      obj.id,
      type,
      JSON.stringify(obj),
    );
  }

  private list<K extends keyof Stored>(type: K): Array<Stored[K]> {
    return this.db
      .all<{ data: string }>('SELECT data FROM fake_stripe_objects WHERE type = ? ORDER BY seq', type)
      .map((r) => JSON.parse(r.data) as Stored[K]);
  }

  /** Same key, same result, like Stripe's Idempotency-Key header. */
  private idempotent<T>(scope: string, key: string, fn: () => T): T {
    const id = `idem_${scope}_${key}`;
    const hit = this.load('idempotency', id);
    if (hit) return hit.result as T;
    const result = this.db.tx(() => {
      const r = fn();
      this.save('idempotency', { id, result: r });
      return r;
    });
    return result;
  }

  private moveBalance(accountId: string | null, delta: number): void {
    const id = accountId ? `bal_${accountId}` : 'bal_platform';
    const bal = this.load('balance', id) ?? { id, available: 0 };
    bal.available += delta;
    this.save('balance', bal);
  }

  // ---------------------------------------------------------------- events

  private emit(type: string, object: object, account: string | null = null): FakeEventRecord {
    const id = this.id('evt');
    const created = this.now();
    const payload = JSON.stringify({
      id,
      object: 'event',
      api_version: API_VERSION,
      created,
      type,
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      ...(account ? { account } : {}),
      data: { object },
    });
    const record: FakeEventRecord = {
      id,
      type,
      created,
      account,
      payload,
      delivery: { status: 'pending', attempts: 0, lastStatus: null },
    };
    this.save('event', record);
    if (this.autoDeliver) queueMicrotask(() => void this.deliver(id));
    return record;
  }

  /** Sends one event to the webhook endpoint. Safe to call again (that is a resend). */
  deliver(eventId: string): Promise<void> {
    const p = this.doDeliver(eventId).finally(() => this.inFlight.delete(p));
    this.inFlight.add(p);
    return p;
  }

  private async doDeliver(eventId: string): Promise<void> {
    // The event may belong to a transaction that rolled back.
    const record = this.load('event', eventId);
    if (!record || !this.endpoint) return;
    let status: number | null = null;
    try {
      const res = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'stripe-signature': signPayload(record.payload, this.webhookSecret),
          'user-agent': 'FakeStripe/1.0 (demo mode)',
        },
        body: record.payload,
      });
      status = res.status;
      await res.arrayBuffer();
    } catch {
      status = null;
    }
    const fresh = this.load('event', eventId);
    if (!fresh) return;
    fresh.delivery = {
      status: status !== null && status >= 200 && status < 300 ? 'delivered' : 'failed',
      attempts: fresh.delivery.attempts + 1,
      lastStatus: status,
    };
    this.save('event', fresh);
  }

  /** Resolves once every delivery started so far has finished. */
  async flush(): Promise<void> {
    // Let queued microtasks start their deliveries first.
    await new Promise((r) => setImmediate(r));
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight]);
      await new Promise((r) => setImmediate(r));
    }
  }

  events(limit = 50): FakeEventRecord[] {
    return this.list('event').slice(-limit).reverse();
  }

  pendingEvents(): FakeEventRecord[] {
    return this.list('event').filter((e) => e.delivery.status !== 'delivered');
  }

  // ---------------------------------------------------------------- port: accounts

  async createConnectedAccount(input: CreateAccountInput, idempotencyKey: string): Promise<{ accountId: string }> {
    if (!input.email) throw new FakeStripeError('contact_email is required for the recipient configuration');
    return this.idempotent('account', idempotencyKey, () => {
      const account: FakeAccount = {
        id: this.id('acct'),
        email: input.email,
        display_name: input.displayName,
        country: input.country,
        metadata: { seller_id: input.sellerId },
        transfers: 'restricted',
        requirements: [
          'Business type',
          'Representative identity',
          'Bank account for payouts',
          'Terms of service acceptance',
        ],
        created: this.now(),
      };
      this.save('account', account);
      return { accountId: account.id };
    });
  }

  async createOnboardingLink(
    accountId: string,
    urls: { refreshUrl: string; returnUrl: string },
  ): Promise<{ url: string }> {
    this.must('account', accountId);
    const q = new URLSearchParams({ return_url: urls.returnUrl, refresh_url: urls.refreshUrl });
    return { url: `${this.options.publicUrl}/demo/onboarding/${accountId}?${q}` };
  }

  async getAccountStatus(accountId: string): Promise<AccountStatus> {
    const a = this.must('account', accountId);
    return { accountId, transfers: a.transfers, requirementsDue: [...a.requirements] };
  }

  getAccount(accountId: string): FakeAccount {
    return this.must('account', accountId);
  }

  // ---------------------------------------------------------------- port: payments

  async createCheckoutSession(
    input: CreateCheckoutInput,
    idempotencyKey: string,
  ): Promise<{ id: string; url: string }> {
    return this.idempotent('checkout', idempotencyKey, () => {
      const dest = this.must('account', input.destinationAccountId);
      if (dest.transfers !== 'active') {
        throw new FakeStripeError(
          'Your destination account needs to have the stripe_balance.stripe_transfers capability enabled.',
        );
      }
      const total = input.amount + input.tip;
      if (total < MIN_TOTAL) throw new FakeStripeError('Amount must be at least 50 cents.');
      if (input.applicationFee >= total)
        throw new FakeStripeError('application_fee_amount must be less than the amount.');
      const id = this.id('cs_test');
      const session: FakeSession = {
        id,
        object: 'checkout.session',
        status: 'open',
        payment_status: 'unpaid',
        url: `${this.options.publicUrl}/demo/checkout/${id}`,
        amount_total: total,
        currency: input.currency,
        client_reference_id: input.paymentId,
        metadata: { payment_id: input.paymentId, seller_id: input.sellerId },
        payment_intent: null,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        line_items: [
          { name: `Payment to ${input.sellerName}`, amount: input.amount },
          ...(input.tip > 0 ? [{ name: 'Tip', amount: input.tip }] : []),
        ],
        payment_intent_data: {
          application_fee_amount: input.applicationFee,
          transfer_data: { destination: input.destinationAccountId },
        },
        created: this.now(),
      };
      this.save('checkout_session', session);
      return { id, url: session.url };
    });
  }

  getCheckoutSession(id: string): FakeSession {
    return this.must('checkout_session', id);
  }

  openCheckoutSessions(): FakeSession[] {
    return this.list('checkout_session').filter((s) => s.status === 'open');
  }

  async getPaymentDetails(paymentIntentId: string): Promise<PaymentDetails> {
    const pi = this.must('payment_intent', paymentIntentId);
    const ch = this.must('charge', pi.charge);
    const tr = this.must('transfer', pi.transfer);
    const fee = this.must('application_fee', pi.application_fee);
    return {
      paymentIntentId: pi.id,
      status: pi.status,
      amount: pi.amount,
      currency: pi.currency,
      metadata: { ...pi.metadata },
      chargeId: ch.id,
      stripeFee: ch.stripe_fee,
      transferId: tr.id,
      transferAmount: tr.amount,
      destination: tr.destination,
      applicationFeeId: fee.id,
      applicationFeeAmount: fee.amount,
      applicationFeeRefunded: fee.amount_refunded,
      amountRefunded: ch.amount_refunded,
      created: pi.created,
    };
  }

  async createRefund(
    input: { paymentIntentId: string; amount: number; paymentId: string },
    idempotencyKey: string,
  ): Promise<{ id: string; status: RefundDetails['status'] }> {
    const result = this.idempotent('refund', idempotencyKey, () => {
      const pi = this.must('payment_intent', input.paymentIntentId);
      const ch = this.must('charge', pi.charge);
      const tr = this.must('transfer', pi.transfer);
      const fee = this.must('application_fee', pi.application_fee);
      if (this.list('dispute').some((d) => d.charge === ch.id && d.status !== 'won')) {
        throw new FakeStripeError(`Charge ${ch.id} has been disputed and cannot be refunded.`, 400, 'charge_disputed');
      }
      if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
        throw new FakeStripeError('Refund amount must be a positive integer.');
      }
      if (input.amount > ch.amount - ch.amount_refunded) {
        throw new FakeStripeError(
          `Refund amount (${input.amount}) is greater than unrefunded amount on charge (${
            ch.amount - ch.amount_refunded
          }).`,
        );
      }
      const b = computeRefundBreakdown({
        refund: input.amount,
        total: ch.amount,
        transferAmount: tr.amount,
        applicationFee: fee.amount,
        alreadyRefunded: ch.amount_refunded,
      });
      ch.amount_refunded += input.amount;
      tr.amount_reversed += b.transferReversal;
      fee.amount_refunded += b.applicationFeeRefund;
      this.save('charge', ch);
      this.save('transfer', tr);
      this.save('application_fee', fee);
      this.moveBalance(null, b.platformDelta);
      this.moveBalance(tr.destination, b.sellerDelta);
      const refund: FakeRefund = {
        id: this.id('re'),
        object: 'refund',
        amount: input.amount,
        charge: ch.id,
        payment_intent: pi.id,
        status: 'succeeded',
        transfer_reversal_amount: b.transferReversal,
        application_fee_refund: b.applicationFeeRefund,
        metadata: { payment_id: input.paymentId },
        created: this.now(),
      };
      this.save('refund', refund);
      this.emit('refund.created', refund);
      this.emit('charge.refunded', this.chargeJson(ch));
      return { id: refund.id, status: refund.status };
    });
    return result;
  }

  async listRefunds(paymentIntentId: string): Promise<RefundDetails[]> {
    return this.list('refund')
      .filter((r) => r.payment_intent === paymentIntentId)
      .map((r) => ({
        id: r.id,
        paymentIntentId,
        amount: r.amount,
        status: r.status,
        transferReversalAmount: r.transfer_reversal_amount,
        created: r.created,
      }));
  }

  async getBalance(accountId: string | null): Promise<Balance> {
    const bal = this.load('balance', accountId ? `bal_${accountId}` : 'bal_platform');
    return { available: bal?.available ?? 0, pending: 0 };
  }

  verifyWebhook(rawBody: Buffer, signatureHeader: string | undefined): ProviderEvent {
    verifySignature(rawBody, signatureHeader, [this.webhookSecret]);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new WebhookSignatureError('Payload is not valid JSON');
    }
    const e = parsed as {
      id?: unknown;
      type?: unknown;
      created?: unknown;
      account?: unknown;
      data?: { object?: unknown };
    };
    if (typeof e.id !== 'string' || typeof e.type !== 'string' || typeof e.created !== 'number' || !e.data?.object) {
      throw new WebhookSignatureError('Payload is not a Stripe event');
    }
    return {
      id: e.id,
      type: e.type,
      created: e.created,
      account: typeof e.account === 'string' ? e.account : null,
      object: e.data.object as Record<string, unknown>,
    };
  }

  // ---------------------------------------------------------------- demo controls

  /** What the seller does on the hosted onboarding form. */
  completeOnboarding(accountId: string): void {
    this.db.tx(() => {
      const a = this.must('account', accountId);
      a.transfers = 'active';
      a.requirements = [];
      this.save('account', a);
      this.emit('account.updated', this.accountV1Json(a), a.id);
    });
  }

  /** Moves an active account back to restricted, as when new requirements come due. */
  restrictAccount(accountId: string, requirement = 'Updated identity document'): void {
    this.db.tx(() => {
      const a = this.must('account', accountId);
      a.transfers = 'restricted';
      a.requirements = [requirement];
      this.save('account', a);
      this.emit('account.updated', this.accountV1Json(a), a.id);
    });
  }

  /** What the buyer does on the hosted checkout page. Returns the success URL. */
  payCheckoutSession(sessionId: string): { redirectUrl: string; paymentIntentId: string } {
    return this.db.tx(() => {
      const s = this.must('checkout_session', sessionId);
      if (s.status !== 'open') throw new FakeStripeError(`This Checkout Session is ${s.status}.`);
      const dest = s.payment_intent_data.transfer_data.destination;
      const total = s.amount_total;
      const appFee = s.payment_intent_data.application_fee_amount;
      const stripeFee = estimateStripeFee(total);
      const created = this.now();

      const charge: FakeCharge = {
        id: this.id('ch'),
        payment_intent: '',
        amount: total,
        stripe_fee: stripeFee,
        balance_transaction: this.id('txn'),
        amount_refunded: 0,
        created,
      };
      // Destination charge: the full amount goes to the seller, then the
      // application fee comes back to the platform.
      const transfer: FakeTransfer = { id: this.id('tr'), amount: total, destination: dest, amount_reversed: 0 };
      const fee: FakeApplicationFee = { id: this.id('fee'), amount: appFee, amount_refunded: 0, account: dest };
      const pi: FakePaymentIntent = {
        id: this.id('pi'),
        amount: total,
        currency: s.currency,
        status: 'succeeded',
        metadata: { ...s.metadata },
        charge: charge.id,
        transfer: transfer.id,
        application_fee: fee.id,
        destination: dest,
        created,
      };
      charge.payment_intent = pi.id;
      this.save('charge', charge);
      this.save('transfer', transfer);
      this.save('application_fee', fee);
      this.save('payment_intent', pi);

      this.moveBalance(null, total - stripeFee); // charge settles in the platform balance
      this.moveBalance(null, -total); // transfer out
      this.moveBalance(dest, total); // transfer in
      this.moveBalance(dest, -appFee); // application fee out of the seller
      this.moveBalance(null, appFee); // application fee into the platform

      s.status = 'complete';
      s.payment_status = 'paid';
      s.payment_intent = pi.id;
      this.save('checkout_session', s);

      this.emit('checkout.session.completed', s);
      this.emit('payment_intent.succeeded', this.paymentIntentJson(pi));
      return { redirectUrl: s.success_url.replace('{CHECKOUT_SESSION_ID}', s.id), paymentIntentId: pi.id };
    });
  }

  expireCheckoutSession(sessionId: string): void {
    this.db.tx(() => {
      const s = this.must('checkout_session', sessionId);
      if (s.status !== 'open') return;
      s.status = 'expired';
      this.save('checkout_session', s);
      this.emit('checkout.session.expired', s);
    });
  }

  createDispute(paymentIntentId: string, reason = 'fraudulent'): FakeDispute {
    return this.db.tx(() => {
      const pi = this.must('payment_intent', paymentIntentId);
      const ch = this.must('charge', pi.charge);
      if (this.list('dispute').some((d) => d.charge === ch.id))
        throw new FakeStripeError('Charge is already disputed.');
      const amount = ch.amount - ch.amount_refunded;
      if (amount <= 0) throw new FakeStripeError('A fully refunded charge cannot be disputed.');
      const withdrawal = {
        id: this.id('txn'),
        amount: -amount,
        fee: DISPUTE_FEE,
        net: -(amount + DISPUTE_FEE),
        type: 'adjustment',
      };
      const dispute: FakeDispute = {
        id: this.id('du'),
        object: 'dispute',
        amount,
        currency: pi.currency,
        charge: ch.id,
        payment_intent: pi.id,
        reason,
        status: 'needs_response',
        balance_transactions: [withdrawal],
        created: this.now(),
      };
      // With destination charges the platform balance pays for disputes.
      this.moveBalance(null, withdrawal.net);
      this.save('dispute', dispute);
      this.emit('charge.dispute.created', dispute);
      this.emit('charge.dispute.funds_withdrawn', dispute);
      return dispute;
    });
  }

  closeDispute(disputeId: string, outcome: 'won' | 'lost'): FakeDispute {
    return this.db.tx(() => {
      const d = this.must('dispute', disputeId);
      if (d.status === 'won' || d.status === 'lost') throw new FakeStripeError('Dispute is already closed.');
      d.status = outcome;
      if (outcome === 'won') {
        const back = { id: this.id('txn'), amount: d.amount, fee: 0, net: d.amount, type: 'adjustment' };
        d.balance_transactions.push(back);
        this.moveBalance(null, back.net);
        this.save('dispute', d);
        this.emit('charge.dispute.funds_reinstated', d);
      } else {
        this.save('dispute', d);
      }
      this.emit('charge.dispute.closed', d);
      return d;
    });
  }

  disputes(): FakeDispute[] {
    return this.list('dispute');
  }

  /** Pays out a connected account's available balance (or part of it). */
  createPayout(accountId: string, amount?: number): FakePayout {
    return this.db.tx(() => {
      this.must('account', accountId);
      const bal = this.load('balance', `bal_${accountId}`)?.available ?? 0;
      const value = amount ?? bal;
      if (value <= 0) throw new FakeStripeError('Insufficient funds in the connected account balance.');
      if (value > bal) throw new FakeStripeError('Payout amount exceeds the available balance.');
      const now = this.now();
      const payout: FakePayout = {
        id: this.id('po'),
        object: 'payout',
        amount: value,
        currency: this.options.currency,
        status: 'pending',
        arrival_date: now + 2 * 86400,
        created: now,
        account: accountId,
      };
      this.moveBalance(accountId, -value);
      this.save('payout', payout);
      this.emit('payout.created', payout, accountId);
      return payout;
    });
  }

  settlePayout(payoutId: string, outcome: 'paid' | 'failed'): FakePayout {
    return this.db.tx(() => {
      const p = this.must('payout', payoutId);
      if (p.status === 'paid' || p.status === 'failed') throw new FakeStripeError(`Payout is already ${p.status}.`);
      p.status = outcome;
      if (outcome === 'failed') this.moveBalance(p.account, p.amount);
      this.save('payout', p);
      this.emit(`payout.${outcome}`, p, p.account);
      return p;
    });
  }

  accounts(): FakeAccount[] {
    return this.list('account');
  }

  paymentIntents(): FakePaymentIntent[] {
    return this.list('payment_intent');
  }

  // ---------------------------------------------------------------- JSON shapes

  private accountV1Json(a: FakeAccount): object {
    return {
      id: a.id,
      object: 'account',
      email: a.email,
      business_profile: { name: a.display_name },
      capabilities: {
        transfers: a.transfers === 'active' ? 'active' : a.transfers === 'pending' ? 'pending' : 'inactive',
      },
      charges_enabled: false,
      payouts_enabled: a.transfers === 'active',
      details_submitted: a.requirements.length === 0,
      requirements: { currently_due: a.requirements, past_due: [], eventually_due: [] },
      metadata: a.metadata,
      created: a.created,
    };
  }

  private paymentIntentJson(pi: FakePaymentIntent): object {
    return {
      id: pi.id,
      object: 'payment_intent',
      amount: pi.amount,
      currency: pi.currency,
      status: pi.status,
      latest_charge: pi.charge,
      metadata: pi.metadata,
      transfer_data: { destination: pi.destination },
      created: pi.created,
    };
  }

  private chargeJson(ch: FakeCharge): object {
    return {
      id: ch.id,
      object: 'charge',
      amount: ch.amount,
      amount_refunded: ch.amount_refunded,
      refunded: ch.amount_refunded === ch.amount,
      payment_intent: ch.payment_intent,
      balance_transaction: ch.balance_transaction,
      created: ch.created,
    };
  }
}
