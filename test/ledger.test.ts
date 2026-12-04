import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Db } from '../src/server/db';
import { Accounts, Ledger, LedgerError } from '../src/server/ledger';

let db: Db;
let ledger: Ledger;
beforeEach(() => {
  db = new Db(':memory:');
  ledger = new Ledger(db);
});
afterEach(() => db.close());

const charge = (key = 'ch_1', amount = 1000) => ({
  idempotencyKey: key,
  refType: 'charge',
  refId: key,
  description: 'test charge',
  currency: 'usd',
  entries: [
    { account: Accounts.platform, amount },
    { account: Accounts.buyers, amount: -amount },
  ],
});

describe('ledger', () => {
  it('posts a balanced transaction and updates balances', () => {
    const { created, transaction } = ledger.post(charge());
    expect(created).toBe(true);
    expect(transaction.entries).toHaveLength(2);
    expect(ledger.balance(Accounts.platform)).toBe(1000);
    expect(ledger.balance(Accounts.buyers)).toBe(-1000);
    expect(ledger.trialBalance()).toBe(0);
  });

  it('rejects transactions that do not sum to zero', () => {
    expect(() =>
      ledger.post({
        ...charge(),
        entries: [
          { account: 'a', amount: 100 },
          { account: 'b', amount: -99 },
        ],
      }),
    ).toThrow(/does not balance/);
    expect(ledger.trialBalance()).toBe(0);
  });

  it('rejects non-integer amounts', () => {
    expect(() =>
      ledger.post({
        ...charge(),
        entries: [
          { account: 'a', amount: 10.5 },
          { account: 'b', amount: -10.5 },
        ],
      }),
    ).toThrow(/integer/);
  });

  it('needs at least two non-zero entries after merging', () => {
    expect(() =>
      ledger.post({
        ...charge(),
        entries: [
          { account: 'a', amount: 5 },
          { account: 'a', amount: -5 },
        ],
      }),
    ).toThrow(LedgerError);
  });

  it('is idempotent on the Stripe object id', () => {
    ledger.post(charge('ch_dup'));
    const second = ledger.post(charge('ch_dup'));
    expect(second.created).toBe(false);
    expect(ledger.balance(Accounts.platform)).toBe(1000);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ledger_transactions')?.n).toBe(1);
  });

  it('treats the same entries in a different order as the same transaction', () => {
    ledger.post(charge('ch_order'));
    const reordered = { ...charge('ch_order'), entries: [...charge('ch_order').entries].reverse() };
    expect(ledger.post(reordered).created).toBe(false);
  });

  it('throws when an idempotency key is reused with different entries', () => {
    ledger.post(charge('ch_conflict', 1000));
    expect(() => ledger.post(charge('ch_conflict', 2000))).toThrow(/different entries/);
  });

  it('is append only at the database level', () => {
    ledger.post(charge());
    expect(() => db.run('UPDATE ledger_entries SET amount = 1')).toThrow(/append only/);
    expect(() => db.run('DELETE FROM ledger_entries')).toThrow(/append only/);
  });

  it('rolls back the whole transaction when an outer step fails', () => {
    expect(() =>
      db.tx(() => {
        ledger.post(charge('ch_rollback'));
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(ledger.has('ch_rollback')).toBe(false);
    expect(ledger.balance(Accounts.platform)).toBe(0);
  });

  it('lists balances, recent transactions and filters by account', () => {
    ledger.post(charge('ch_a', 500));
    ledger.post({
      idempotencyKey: 'tr_a',
      refType: 'transfer',
      refId: 'tr_a',
      description: 'transfer',
      currency: 'usd',
      entries: [
        { account: Accounts.seller('acct_1'), amount: 500 },
        { account: Accounts.platform, amount: -500 },
      ],
    });
    expect(ledger.balances()).toEqual([
      { account: 'external:buyers', balance: -500 },
      { account: 'platform:balance', balance: 0 },
      { account: 'seller:acct_1:balance', balance: 500 },
    ]);
    expect(ledger.recent(10).map((t) => t.idempotencyKey)).toEqual(['tr_a', 'ch_a']);
    expect(ledger.recent(10, Accounts.seller('acct_1')).map((t) => t.idempotencyKey)).toEqual(['tr_a']);
    expect(ledger.sumFor(Accounts.platform, 'charge')).toBe(500);
  });
});
