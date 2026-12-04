import { nowIso, type Db } from './db';
import type { Marketplace } from './marketplace';
import type { ProviderEvent } from './payments/provider';

export type HandlerResult = 'processed' | 'ignored';
export type EventHandler = (event: ProviderEvent) => Promise<HandlerResult>;

export interface InboxRow {
  id: string;
  type: string;
  account: string | null;
  stripe_created: number;
  status: 'pending' | 'processed' | 'ignored' | 'failed';
  attempts: number;
  last_error: string | null;
  received_at: string;
  processed_at: string | null;
}

export interface InboxOptions {
  /** Attempts before an event is parked as failed. */
  maxAttempts?: number;
  /** First retry delay. Doubles each attempt, capped at five minutes. */
  baseDelayMs?: number;
  onError?: (event: ProviderEvent, error: unknown) => void;
}

/**
 * Webhook inbox. The HTTP handler only verifies the signature and inserts the
 * event (the event id is the primary key, so a redelivery is a no-op), then
 * answers 200. Processing happens here, one event at a time, with retries and
 * backoff. Handlers re-read state from the provider, so the order in which
 * Stripe delivers events does not matter.
 */
export class WebhookInbox {
  private running: Promise<void> | null = null;
  private again = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;

  constructor(
    private readonly db: Db,
    private readonly handle: EventHandler,
    private readonly options: InboxOptions = {},
  ) {
    this.maxAttempts = options.maxAttempts ?? 8;
    this.baseDelayMs = options.baseDelayMs ?? 1000;
  }

  /** Stores a verified event. Returns false if it was already received. */
  ingest(event: ProviderEvent): boolean {
    const { changes } = this.db.run(
      `INSERT INTO webhook_events (id, type, account, stripe_created, payload, received_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      event.id,
      event.type,
      event.account,
      event.created,
      JSON.stringify(event),
      nowIso(),
    );
    return changes === 1;
  }

  /** Starts processing in the background if it is not already running. */
  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.loop().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        this.kick();
      }
    });
  }

  /** Processes everything that is due, then resolves. */
  async drain(): Promise<void> {
    do {
      this.kick();
      await this.running;
    } while (this.running || this.nextDue() !== undefined);
  }

  start(intervalMs = 2000): void {
    this.stop();
    this.timer = setInterval(() => this.kick(), intervalMs);
    this.timer.unref();
    this.kick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private nextDue(): { id: string; payload: string; attempts: number } | undefined {
    return this.db.get(
      `SELECT id, payload, attempts FROM webhook_events
       WHERE status = 'pending' AND next_attempt_at <= ?
       ORDER BY stripe_created, rowid LIMIT 1`,
      Date.now(),
    );
  }

  private async loop(): Promise<void> {
    for (let row = this.nextDue(); row; row = this.nextDue()) {
      const event = JSON.parse(row.payload) as ProviderEvent;
      const attempts = Number(row.attempts) + 1;
      try {
        const result = await this.handle(event);
        this.db.run(
          'UPDATE webhook_events SET status = ?, attempts = ?, last_error = NULL, processed_at = ? WHERE id = ?',
          result,
          attempts,
          nowIso(),
          event.id,
        );
      } catch (err) {
        this.options.onError?.(event, err);
        const message = err instanceof Error ? err.message : String(err);
        const giveUp = attempts >= this.maxAttempts;
        const delay = Math.min(this.baseDelayMs * 2 ** (attempts - 1), 300_000);
        this.db.run(
          'UPDATE webhook_events SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?',
          giveUp ? 'failed' : 'pending',
          attempts,
          message.slice(0, 500),
          Date.now() + delay,
          event.id,
        );
      }
    }
  }

  /** Puts a failed event back in the queue (admin action). */
  retry(eventId: string): boolean {
    const { changes } = this.db.run(
      "UPDATE webhook_events SET status = 'pending', next_attempt_at = 0, attempts = 0 WHERE id = ? AND status = 'failed'",
      eventId,
    );
    if (changes) this.kick();
    return changes === 1;
  }

  list(limit = 100): InboxRow[] {
    return this.db.all<InboxRow>(
      `SELECT id, type, account, stripe_created, status, attempts, last_error, received_at, processed_at
       FROM webhook_events ORDER BY rowid DESC LIMIT ?`,
      limit,
    );
  }
}

// ---------------------------------------------------------------------- handlers

const str = (o: Record<string, unknown>, k: string): string | null =>
  typeof o[k] === 'string' ? (o[k] as string) : null;
const num = (o: Record<string, unknown>, k: string): number | null =>
  typeof o[k] === 'number' ? (o[k] as number) : null;

/** Stripe sends either an id or an expanded object for references. */
const ref = (o: Record<string, unknown>, k: string): string | null => {
  const v = o[k];
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string') return (v as { id: string }).id;
  return null;
};

export const HANDLED_EVENTS = [
  'account.updated',
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'payment_intent.succeeded',
  'charge.refunded',
  'refund.created',
  'refund.updated',
  'refund.failed',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
  'charge.dispute.funds_withdrawn',
  'charge.dispute.funds_reinstated',
  'payout.created',
  'payout.updated',
  'payout.paid',
  'payout.failed',
  'payout.canceled',
] as const;

export function createEventHandler(m: Marketplace): EventHandler {
  return async (event) => {
    const o = event.object;
    const done = (v: unknown): HandlerResult => (v === null ? 'ignored' : 'processed');

    switch (event.type) {
      case 'account.updated': {
        const accountId = event.account ?? str(o, 'id');
        return accountId ? done(await m.syncAccount(accountId)) : 'ignored';
      }

      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const pi = ref(o, 'payment_intent');
        // An async method (bank debit) completes the session before it is paid.
        if (str(o, 'payment_status') !== 'paid' || !pi) return 'processed';
        return done(await m.syncPayment(pi, str(o, 'id') ?? undefined));
      }

      case 'checkout.session.async_payment_failed':
      case 'checkout.session.expired': {
        const id = str(o, 'id');
        if (!id) return 'ignored';
        return done(m.closeCheckoutSession(id, event.type === 'checkout.session.expired' ? 'expired' : 'failed'));
      }

      case 'payment_intent.succeeded': {
        const id = str(o, 'id');
        return id ? done(await m.syncPayment(id)) : 'ignored';
      }

      case 'charge.refunded':
      case 'refund.created':
      case 'refund.updated':
      case 'refund.failed': {
        const pi = ref(o, 'payment_intent');
        return pi ? done(await m.syncRefunds(pi)) : 'ignored';
      }

      case 'charge.dispute.created':
      case 'charge.dispute.updated':
      case 'charge.dispute.closed':
      case 'charge.dispute.funds_withdrawn':
      case 'charge.dispute.funds_reinstated': {
        const id = str(o, 'id');
        if (!id) return 'ignored';
        const bts = Array.isArray(o.balance_transactions)
          ? (o.balance_transactions as Array<Record<string, unknown>>)
          : [];
        return done(
          await m.syncDispute({
            id,
            paymentIntentId: ref(o, 'payment_intent'),
            amount: num(o, 'amount') ?? 0,
            reason: str(o, 'reason') ?? 'general',
            status: str(o, 'status') ?? 'needs_response',
            created: num(o, 'created') ?? event.created,
            balanceTransactions: bts
              .filter((bt) => typeof bt.id === 'string' && typeof bt.amount === 'number')
              .map((bt) => ({ id: bt.id as string, amount: bt.amount as number, fee: num(bt, 'fee') ?? 0 })),
          }),
        );
      }

      case 'payout.created':
      case 'payout.updated':
      case 'payout.paid':
      case 'payout.failed':
      case 'payout.canceled': {
        const id = str(o, 'id');
        const amount = num(o, 'amount');
        if (!id || amount === null) return 'ignored';
        return done(
          m.syncPayout(
            {
              id,
              amount,
              currency: str(o, 'currency') ?? m.config.currency,
              status: str(o, 'status') ?? 'pending',
              arrivalDate: num(o, 'arrival_date'),
              created: num(o, 'created') ?? event.created,
            },
            event.account,
          ),
        );
      }

      default:
        return 'ignored';
    }
  };
}
