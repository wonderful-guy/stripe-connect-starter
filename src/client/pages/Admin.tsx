import { useState } from 'react';
import {
  api,
  type Dispute,
  type InboxRow,
  type LedgerView,
  type Payment,
  type Reconciliation,
  type Summary,
} from '../api';
import { Badge, DisputeBadge, Empty, Mono, Notice, Stat } from '../components';
import { date, money, parseMoney } from '../format';
import { newKey, notifyDataChanged, useData } from '../hooks';
import { Link } from '../router';

type Tab = 'payments' | 'disputes' | 'ledger' | 'reconciliation' | 'webhooks';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'payments', label: 'Payments' },
  { id: 'disputes', label: 'Disputes' },
  { id: 'ledger', label: 'Ledger' },
  { id: 'reconciliation', label: 'Reconciliation' },
  { id: 'webhooks', label: 'Webhook inbox' },
];

export function Admin() {
  const { data: s, error } = useData(() => api<Summary>('/api/admin/summary'));
  const [tab, setTab] = useState<Tab>('payments');

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!s) return <p className="muted">Loading...</p>;
  const c = s.currency;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Platform admin</h1>
          <p className="muted">
            {s.sellers} sellers, {s.activeSellers} active. {s.payments} completed payments.
          </p>
        </div>
        <Badge status={s.trialBalance === 0 ? 'active' : 'failed'}>
          {s.trialBalance === 0 ? 'Ledger balanced' : `Ledger off by ${s.trialBalance}`}
        </Badge>
      </div>

      <div className="stats">
        <Stat label="Gross volume" value={money(s.grossVolume, c)} hint={`${money(s.tips, c)} in tips`} />
        <Stat label="Platform fees" value={money(s.applicationFees, c)} hint="Net of fee refunds" />
        <Stat label="Stripe fees" value={money(s.stripeFees, c)} hint="Processing and dispute fees" />
        <Stat label="Refunded" value={money(s.refunded, c)} />
        <Stat
          label="Open disputes"
          value={s.openDisputes}
          hint={
            s.openDisputes
              ? `${money(s.disputedAmount, c)} held`
              : s.lostDisputes
              ? `${money(s.lostDisputes, c)} lost`
              : 'None'
          }
        />
        <Stat
          label="Platform balance"
          value={money(s.platformBalance, c)}
          hint="Fees minus Stripe costs and disputes"
        />
      </div>

      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? 'on' : ''}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'payments' && <PaymentsTab />}
      {tab === 'disputes' && <DisputesTab />}
      {tab === 'ledger' && <LedgerTab />}
      {tab === 'reconciliation' && <ReconciliationTab />}
      {tab === 'webhooks' && <WebhooksTab />}
    </>
  );
}

function PaymentsTab() {
  const { data, error } = useData(() => api<Payment[]>('/api/admin/payments'));
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return null;
  if (data.length === 0) return <Empty>No payments yet.</Empty>;
  return (
    <div className="table-wrap card flush">
      <table className="table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Seller</th>
            <th className="num">Total</th>
            <th className="num">Fee</th>
            <th className="num">Stripe fee</th>
            <th className="num">Refunded</th>
            <th>Status</th>
            <th>Refund</th>
          </tr>
        </thead>
        <tbody>
          {data.map((p) => (
            <tr key={p.id}>
              <td>
                {date(p.createdAt)}
                <div className="muted tiny">
                  <Mono>{p.paymentIntentId ?? p.id}</Mono>
                </div>
              </td>
              <td>
                <Link href={`/sellers/${p.sellerId}`}>{p.sellerName}</Link>
              </td>
              <td className="num">{money(p.total, p.currency)}</td>
              <td className="num">{money(p.applicationFee, p.currency)}</td>
              <td className="num">{p.stripeFee === null ? '-' : money(p.stripeFee, p.currency)}</td>
              <td className="num">{p.amountRefunded ? money(p.amountRefunded, p.currency) : '-'}</td>
              <td>
                <Badge status={p.status} /> <DisputeBadge status={p.disputeStatus} />
              </td>
              <td>
                <RefundControl payment={p} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RefundControl({ payment }: { payment: Payment }) {
  const pending = (payment.refunds ?? []).filter((r) => r.status === 'pending').reduce((s, r) => s + r.amount, 0);
  const refundable = payment.total - payment.amountRefunded - pending;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState((refundable / 100).toFixed(2));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState(newKey);

  const blockedByDispute = payment.disputeStatus !== null && payment.disputeStatus !== 'won';
  if (
    !(payment.status === 'succeeded' || payment.status === 'partially_refunded') ||
    refundable <= 0 ||
    blockedByDispute
  ) {
    return <span className="muted">-</span>;
  }
  if (!open) {
    return (
      <button className="btn btn-small btn-ghost" onClick={() => setOpen(true)}>
        Refund
      </button>
    );
  }
  const submit = async () => {
    const amount = parseMoney(text);
    if (amount === null || amount <= 0) {
      setError('Enter an amount like 12.50');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/api/payments/${payment.id}/refunds`, { amount, clientKey: key });
      setOpen(false);
      setKey(newKey());
      // The refund is booked when the webhook arrives. Give it a moment.
      setTimeout(notifyDataChanged, 400);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="refund-box">
      <div className="money-input small">
        <span>$</span>
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Refund amount" inputMode="decimal" />
      </div>
      <button className="btn btn-small" onClick={submit} disabled={busy}>
        {busy ? '...' : 'Confirm'}
      </button>
      <button className="btn btn-small btn-ghost" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {error && <div className="error tiny">{error}</div>}
    </div>
  );
}

function DisputesTab() {
  const { data, error } = useData(() => api<Dispute[]>('/api/admin/disputes'));
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return null;
  if (data.length === 0)
    return <Empty>No disputes. With destination charges the platform pays for these, so watch this list.</Empty>;
  return (
    <div className="table-wrap card flush">
      <table className="table">
        <thead>
          <tr>
            <th>Opened</th>
            <th>Dispute</th>
            <th>Seller</th>
            <th>Reason</th>
            <th className="num">Amount</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.id}>
              <td>{date(d.createdAt)}</td>
              <td>
                <Mono>{d.id}</Mono>
              </td>
              <td>{d.sellerName}</td>
              <td>{d.reason.replace(/_/g, ' ')}</td>
              <td className="num">{money(d.amount, d.currency)}</td>
              <td>
                <Badge status={d.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const ACCOUNT_LABELS: Record<string, string> = {
  'platform:balance': 'Platform Stripe balance',
  'external:buyers': 'Buyers (cards)',
  'external:stripe_fees': 'Stripe fees',
  'external:seller_banks': 'Seller bank accounts',
};
const labelFor = (labels: Record<string, string>) => (a: string) =>
  ACCOUNT_LABELS[a] ?? labels[a] ?? (a.startsWith('seller:') ? `Seller ${a.split(':')[1]}` : a);

function LedgerTab() {
  const { data, error } = useData(() => api<LedgerView>('/api/admin/ledger?limit=40'));
  const { data: summary } = useData(() => api<Summary>('/api/admin/summary'));
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return null;
  const c = summary?.currency ?? 'usd';
  const accountLabel = labelFor(data.labels);
  return (
    <div className="grid-ledger">
      <div className="card">
        <h3>Account balances</h3>
        <p className="muted tiny">Positive means money sits in (or went to) the account. Every row sums to zero.</p>
        <table className="table compact">
          <tbody>
            {data.balances.map((b) => (
              <tr key={b.account}>
                <td>
                  {accountLabel(b.account)}
                  <div className="muted tiny">
                    <Mono>{b.account}</Mono>
                  </div>
                </td>
                <td className="num">{money(b.balance, c)}</td>
              </tr>
            ))}
            <tr className="total-row">
              <td>Trial balance</td>
              <td className="num">{money(data.trialBalance, c)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="card flush">
        <table className="table compact">
          <thead>
            <tr>
              <th>Transaction</th>
              <th>Account</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {data.transactions.map((t) =>
              t.entries.map((e, i) => (
                <tr key={`${t.id}-${e.account}`} className={i === 0 ? 'tx-first' : ''}>
                  {i === 0 && (
                    <td rowSpan={t.entries.length}>
                      <div>{t.description}</div>
                      <div className="muted tiny">
                        <Mono>{t.idempotencyKey}</Mono> · {t.refType} · {date(t.occurredAt)}
                      </div>
                    </td>
                  )}
                  <td>{accountLabel(e.account)}</td>
                  <td className={`num ${e.amount < 0 ? 'neg' : 'pos'}`}>{money(e.amount, t.currency)}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ReconciliationTab() {
  const { data, error } = useData(() => api<Reconciliation>('/api/admin/reconciliation'));
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return null;
  return (
    <>
      <Notice kind={data.matched ? 'success' : 'warn'}>
        {data.matched
          ? 'Every ledger balance matches the balance Stripe reports for the same account.'
          : 'Some balances differ. In test mode this can be activity outside this app, or webhooks still in flight.'}
      </Notice>
      <div className="table-wrap card flush">
        <table className="table">
          <thead>
            <tr>
              <th>Account</th>
              <th className="num">Ledger</th>
              <th className="num">Stripe</th>
              <th className="num">Difference</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.account}>
                <td>
                  {r.label}
                  <div className="muted tiny">
                    <Mono>{r.account}</Mono>
                  </div>
                </td>
                <td className="num">{money(r.ledger, data.currency)}</td>
                <td className="num">
                  {r.stripe === null ? <span className="error">{r.error}</span> : money(r.stripe, data.currency)}
                </td>
                <td className="num">
                  {r.difference === null ? (
                    '-'
                  ) : r.difference === 0 ? (
                    <Badge status="active">0</Badge>
                  ) : (
                    <Badge status="failed">{money(r.difference, data.currency)}</Badge>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function WebhooksTab() {
  const { data, error, reload } = useData(() => api<InboxRow[]>('/api/admin/webhooks'));
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return null;
  if (data.length === 0) return <Empty>No events received yet.</Empty>;
  const retry = async (id: string) => {
    await api(`/api/admin/webhooks/${id}/retry`, {});
    setTimeout(reload, 300);
  };
  return (
    <div className="table-wrap card flush">
      <table className="table compact">
        <thead>
          <tr>
            <th>Received</th>
            <th>Event</th>
            <th>Account</th>
            <th>Status</th>
            <th className="num">Attempts</th>
          </tr>
        </thead>
        <tbody>
          {data.map((e) => (
            <tr key={e.id}>
              <td>{date(e.received_at)}</td>
              <td>
                <div className="mono small">{e.type}</div>
                <div className="muted tiny">{e.id}</div>
                {e.last_error && <div className="error tiny">{e.last_error}</div>}
              </td>
              <td>{e.account ? <Mono>{e.account}</Mono> : <span className="muted">platform</span>}</td>
              <td>
                <Badge status={e.status} />{' '}
                {e.status === 'failed' && (
                  <button className="btn btn-small btn-ghost" onClick={() => retry(e.id)}>
                    Retry
                  </button>
                )}
              </td>
              <td className="num">{e.attempts}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
