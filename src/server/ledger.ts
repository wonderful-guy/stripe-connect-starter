import { nowIso, type Db } from './db';

/**
 * Accounts mirror real balances, so each one can be checked against Stripe:
 *
 *   platform:balance          the platform's Stripe balance
 *   seller:<acct_id>:balance  a connected account's Stripe balance
 *   external:buyers           money from (or back to) card holders
 *   external:stripe_fees      processing and dispute fees kept by Stripe
 *   external:seller_banks     money paid out to sellers' bank accounts
 *
 * Amounts are signed integers in minor units. Positive means money flowed into
 * the account (a debit), negative means it flowed out (a credit). Every
 * transaction sums to zero, so money is never created or lost.
 */
export const Accounts = {
  platform: 'platform:balance',
  seller: (stripeAccountId: string) => `seller:${stripeAccountId}:balance`,
  buyers: 'external:buyers',
  stripeFees: 'external:stripe_fees',
  sellerBanks: 'external:seller_banks',
} as const;

export interface EntryInput {
  account: string;
  amount: number;
}

export interface TransactionInput {
  /** Stripe object id (ch_, tr_, fee_, re_, po_, txn_) so every row traces back to Stripe. */
  idempotencyKey: string;
  refType: string;
  refId: string;
  description: string;
  currency: string;
  occurredAt?: string;
  entries: EntryInput[];
}

export interface LedgerEntry {
  account: string;
  amount: number;
}

export interface LedgerTransaction {
  id: number;
  idempotencyKey: string;
  refType: string;
  refId: string;
  description: string;
  currency: string;
  occurredAt: string;
  entries: LedgerEntry[];
}

export class LedgerError extends Error {
  override name = 'LedgerError';
}

/** Drops zero lines and merges duplicates so the stored form is canonical. */
function normalize(entries: EntryInput[]): EntryInput[] {
  const merged = new Map<string, number>();
  for (const e of entries) merged.set(e.account, (merged.get(e.account) ?? 0) + e.amount);
  return [...merged.entries()]
    .filter(([, amount]) => amount !== 0)
    .map(([account, amount]) => ({ account, amount }))
    .sort((a, b) => a.account.localeCompare(b.account));
}

export function validateEntries(entries: EntryInput[]): EntryInput[] {
  for (const e of entries) {
    if (!e.account || typeof e.account !== 'string') throw new LedgerError('entry account is required');
    if (!Number.isSafeInteger(e.amount)) {
      throw new LedgerError(`entry amount for ${e.account} must be an integer in minor units, got ${e.amount}`);
    }
  }
  const sum = entries.reduce((s, e) => s + e.amount, 0);
  if (sum !== 0) throw new LedgerError(`transaction does not balance: entries sum to ${sum}`);
  const clean = normalize(entries);
  if (clean.length < 2) throw new LedgerError('transaction needs at least two non-zero entries');
  return clean;
}

export class Ledger {
  constructor(private readonly db: Db) {}

  /**
   * Posts a balanced transaction once. Posting the same key again with the same
   * entries is a no-op that returns the original. Posting the same key with
   * different entries throws, because that means two code paths disagree about
   * what happened.
   */
  post(input: TransactionInput): { transaction: LedgerTransaction; created: boolean } {
    const entries = validateEntries(input.entries);
    return this.db.tx(() => {
      const existing = this.findByKey(input.idempotencyKey);
      if (existing) {
        const same =
          existing.entries.length === entries.length &&
          existing.entries.every((e, i) => e.account === entries[i]?.account && e.amount === entries[i]?.amount);
        if (!same) {
          throw new LedgerError(`idempotency key ${input.idempotencyKey} was already used with different entries`);
        }
        return { transaction: existing, created: false };
      }
      const occurredAt = input.occurredAt ?? nowIso();
      const { lastInsertRowid } = this.db.run(
        `INSERT INTO ledger_transactions (idempotency_key, ref_type, ref_id, description, currency, occurred_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        input.idempotencyKey,
        input.refType,
        input.refId,
        input.description,
        input.currency,
        occurredAt,
        nowIso(),
      );
      for (const e of entries) {
        this.db.run(
          'INSERT INTO ledger_entries (transaction_id, account, amount) VALUES (?, ?, ?)',
          lastInsertRowid,
          e.account,
          e.amount,
        );
      }
      const transaction = this.findByKey(input.idempotencyKey);
      if (!transaction) throw new LedgerError('transaction vanished after insert');
      return { transaction, created: true };
    });
  }

  has(idempotencyKey: string): boolean {
    return Boolean(this.db.get('SELECT 1 FROM ledger_transactions WHERE idempotency_key = ?', idempotencyKey));
  }

  findByKey(idempotencyKey: string): LedgerTransaction | undefined {
    const row = this.db.get<TxRow>('SELECT * FROM ledger_transactions WHERE idempotency_key = ?', idempotencyKey);
    return row ? this.hydrate([row])[0] : undefined;
  }

  balance(account: string): number {
    const row = this.db.get<{ total: number | null }>(
      'SELECT SUM(amount) AS total FROM ledger_entries WHERE account = ?',
      account,
    );
    return Number(row?.total ?? 0);
  }

  balances(): Array<{ account: string; balance: number }> {
    return this.db
      .all<{ account: string; balance: number }>(
        'SELECT account, SUM(amount) AS balance FROM ledger_entries GROUP BY account ORDER BY account',
      )
      .map((r) => ({ account: r.account, balance: Number(r.balance) }));
  }

  /** Sum of every entry ever posted. Anything other than zero is a bug. */
  trialBalance(): number {
    const row = this.db.get<{ total: number | null }>('SELECT SUM(amount) AS total FROM ledger_entries');
    return Number(row?.total ?? 0);
  }

  /** Sum of entries for one account across transactions of a given type. */
  sumFor(account: string, refType: string): number {
    const row = this.db.get<{ total: number | null }>(
      `SELECT SUM(e.amount) AS total FROM ledger_entries e
       JOIN ledger_transactions t ON t.id = e.transaction_id
       WHERE e.account = ? AND t.ref_type = ?`,
      account,
      refType,
    );
    return Number(row?.total ?? 0);
  }

  recent(limit = 50, account?: string): LedgerTransaction[] {
    const rows = account
      ? this.db.all<TxRow>(
          `SELECT DISTINCT t.* FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id
           WHERE e.account = ? ORDER BY t.id DESC LIMIT ?`,
          account,
          limit,
        )
      : this.db.all<TxRow>('SELECT * FROM ledger_transactions ORDER BY id DESC LIMIT ?', limit);
    return this.hydrate(rows);
  }

  private hydrate(rows: TxRow[]): LedgerTransaction[] {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => Number(r.id));
    const entries = this.db.all<{ transaction_id: number; account: string; amount: number }>(
      `SELECT transaction_id, account, amount FROM ledger_entries
       WHERE transaction_id IN (${ids.map(() => '?').join(',')}) ORDER BY account`,
      ...ids,
    );
    return rows.map((r) => ({
      id: Number(r.id),
      idempotencyKey: r.idempotency_key,
      refType: r.ref_type,
      refId: r.ref_id,
      description: r.description,
      currency: r.currency,
      occurredAt: r.occurred_at,
      entries: entries
        .filter((e) => Number(e.transaction_id) === Number(r.id))
        .map((e) => ({ account: e.account, amount: Number(e.amount) })),
    }));
  }
}

interface TxRow {
  id: number;
  idempotency_key: string;
  ref_type: string;
  ref_id: string;
  description: string;
  currency: string;
  occurred_at: string;
}
