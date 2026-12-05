import { useEffect, useState, type KeyboardEvent } from 'react';
import {
  api,
  type Dispute,
  type InboxRow,
  type LedgerView,
  type Payment,
  type Reconciliation,
  type Summary,
} from '../api';
import { Badge, DisputeBadge, Empty, FieldError, Mono, Notice, Stat } from '../components';
import { date, money, parseMoney } from '../format';
import { newKey, notifyDataChanged, useData, useFresh, useSlider, useSort } from '../hooks';
import { Link } from '../router';
import {
  Bars,
  Button,
  Count,
  Dialog,
  Icon,
  LoadingLabel,
  Money,
  Skeleton,
  SkeletonStats,
  SkeletonTable,
  SortTh,
  useToast,
} from '../ui';
import { ChartLegend, paymentBars } from './SellerDashboard';

type Tab = 'payments' | 'disputes' | 'ledger' | 'reconciliation' | 'webhooks';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'payments', label: 'Payments' },
  { id: 'disputes', label: 'Disputes' },
  { id: 'ledger', label: 'Ledger' },
  { id: 'reconciliation', label: 'Reconciliation' },
  { id: 'webhooks', label: 'Webhook inbox' },
];

/** The open tab lives in the URL hash, so a reload or a shared link keeps it. */
function tabFromHash(): Tab {
  const id = window.location.hash.slice(1);
  return TABS.some((t) => t.id === id) ? (id as Tab) : 'payments';
}

export function Admin() {
  const { data: s, error } = useData(() => api<Summary>('/api/admin/summary'));
  const { data: payments, error: paymentsError } = useData(() => api<Payment[]>('/api/admin/payments'));
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const tabs = useSlider<HTMLDivElement>(`${tab}-${s ? 1 : 0}`);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const pick = (id: Tab) => {
    setTab(id);
    window.history.replaceState(null, '', id === 'payments' ? window.location.pathname : `#${id}`);
  };

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]!;
    pick(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  };

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!s)
    return (
      <>
        <LoadingLabel>Loading platform admin</LoadingLabel>
        <div className="page-head" aria-hidden="true">
          <div className="skeleton-stack" style={{ width: 320 }}>
            <Skeleton w="55%" h={26} />
            <Skeleton w="90%" />
          </div>
        </div>
        <SkeletonStats count={6} />
        <SkeletonTable rows={6} cols={6} />
      </>
    );
  const c = s.currency;
  const bars = payments ? paymentBars(payments) : [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Platform admin</h1>
          <p className="sub">
            {s.sellers} sellers, {s.activeSellers} active. {s.payments} completed payments.
          </p>
        </div>
        <Badge status={s.trialBalance === 0 ? 'active' : 'failed'}>
          {s.trialBalance === 0 ? 'Ledger balanced' : `Ledger off by ${s.trialBalance}`}
        </Badge>
      </div>

      <div className="stats stats-6 stagger">
        <Stat
          accent
          icon="card"
          label="Gross volume"
          value={<Money value={s.grossVolume} currency={c} countUp />}
          hint={`${money(s.tips, c)} in tips`}
        />
        <Stat
          icon="wallet"
          label="Platform fees"
          value={<Money value={s.applicationFees} currency={c} countUp />}
          hint="Net of fee refunds"
        />
        <Stat
          icon="bolt"
          label="Stripe fees"
          value={<Money value={s.stripeFees} currency={c} countUp />}
          hint="Processing and dispute fees"
        />
        <Stat icon="refund" label="Refunded" value={<Money value={s.refunded} currency={c} countUp />} />
        <Stat
          icon="shield"
          label="Open disputes"
          value={<Count value={s.openDisputes} />}
          hint={
            s.openDisputes ? (
              <span className="delta delta-neg">{money(s.disputedAmount, c)} held</span>
            ) : s.lostDisputes ? (
              `${money(s.lostDisputes, c)} lost`
            ) : (
              'None'
            )
          }
        />
        <Stat
          icon="scale"
          label="Platform balance"
          value={
            <span className={s.platformBalance < 0 ? 'neg' : undefined}>
              <Money value={s.platformBalance} currency={c} countUp />
            </span>
          }
          hint="Fees minus Stripe costs and disputes"
        />
      </div>

      {bars.length > 1 && (
        <div className="card chart-card">
          <div className="chart-head">
            <h2>Recent payments</h2>
            <ChartLegend />
          </div>
          <Bars data={bars} format={(v) => money(v, c)} />
        </div>
      )}

      <div className="tabs-scroll">
        <div className="tabs" role="tablist" aria-label="Admin sections" ref={tabs.ref} onKeyDown={onTabKey}>
          <span className="slider" style={tabs.style} aria-hidden="true" />
          {TABS.map((t) => (
            <button
              key={t.id}
              id={`tab-${t.id}`}
              role="tab"
              aria-selected={tab === t.id}
              aria-controls="tab-panel"
              tabIndex={tab === t.id ? 0 : -1}
              data-active={tab === t.id}
              className={tab === t.id ? 'on' : ''}
              onClick={() => pick(t.id)}
            >
              {t.label}
              {t.id === 'disputes' && s.openDisputes > 0 && <span className="tab-count">{s.openDisputes}</span>}
            </button>
          ))}
        </div>
      </div>
      <div className="tab-panel" id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} key={tab}>
        {tab === 'payments' && <PaymentsTab data={payments} error={paymentsError} />}
        {tab === 'disputes' && <DisputesTab />}
        {tab === 'ledger' && <LedgerTab />}
        {tab === 'reconciliation' && <ReconciliationTab />}
        {tab === 'webhooks' && <WebhooksTab />}
      </div>
    </>
  );
}

function PaymentsTab({ data, error }: { data: Payment[] | null; error: string | null }) {
  const fresh = useFresh(data ? data.map((p) => p.id) : null);
  const { sorted, sort, toggle } = useSort(
    data ?? [],
    {
      date: (p) => p.createdAt,
      seller: (p) => p.sellerName ?? '',
      total: (p) => p.total,
      fee: (p) => p.applicationFee,
    },
    { key: 'date', dir: 'desc' },
  );
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <SkeletonTable rows={6} cols={6} />;
  if (data.length === 0)
    return (
      <Empty
        icon="card"
        action={
          <Link className="btn btn-secondary btn-sm" href="/">
            <span>Pick a seller to pay</span>
          </Link>
        }
      >
        No payments yet.
      </Empty>
    );
  return (
    <div className="card flush">
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <SortTh id="date" sort={sort} onSort={toggle}>
                Date
              </SortTh>
              <SortTh id="seller" sort={sort} onSort={toggle}>
                Seller
              </SortTh>
              <SortTh id="total" sort={sort} onSort={toggle} num>
                Total
              </SortTh>
              <SortTh id="fee" sort={sort} onSort={toggle} num>
                Fee
              </SortTh>
              <th className="num">Stripe fee</th>
              <th className="num">Refunded</th>
              <th>Status</th>
              <th>Refund</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((p) => (
              <tr key={p.id} className={fresh.has(p.id) ? 'row-new' : ''}>
                <td>
                  {date(p.createdAt)}
                  <div className="muted tiny">
                    <Mono>{p.paymentIntentId ?? p.id}</Mono>
                  </div>
                </td>
                <td>
                  <Link href={`/sellers/${p.sellerId}`}>{p.sellerName}</Link>
                </td>
                <td className="num strong">{money(p.total, p.currency)}</td>
                <td className="num">{money(p.applicationFee, p.currency)}</td>
                <td className="num">{p.stripeFee === null ? '-' : money(p.stripeFee, p.currency)}</td>
                <td className={`num ${p.amountRefunded ? 'neg' : 'muted'}`}>
                  {p.amountRefunded ? money(p.amountRefunded, p.currency) : '-'}
                </td>
                <td>
                  <span className="badges">
                    <Badge status={p.status} /> <DisputeBadge status={p.disputeStatus} />
                  </span>
                </td>
                <td>
                  <RefundControl payment={p} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
  const toast = useToast();

  const blockedByDispute = payment.disputeStatus !== null && payment.disputeStatus !== 'won';
  if (
    !(payment.status === 'succeeded' || payment.status === 'partially_refunded') ||
    refundable <= 0 ||
    blockedByDispute
  ) {
    return <span className="muted">-</span>;
  }
  const start = () => {
    setText((refundable / 100).toFixed(2));
    setError(null);
    setOpen(true);
  };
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
      toast('success', `Refund of ${money(amount, payment.currency)} requested. It is booked when the webhook arrives.`);
      // The refund is booked when the webhook arrives. Give it a moment.
      setTimeout(notifyDataChanged, 400);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const parsed = parseMoney(text);
  return (
    <>
      <Button variant="secondary" size="sm" icon="refund" onClick={start}>
        Refund
      </Button>
      {open && (
        <Dialog
          title="Refund this payment?"
          onClose={() => !busy && setOpen(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="danger" onClick={submit} loading={busy}>
                {busy ? 'Refunding...' : 'Confirm'}
                {!busy && parsed ? ` refund of ${money(parsed, payment.currency)}` : ''}
              </Button>
            </>
          }
        >
          <p className="muted">
            Money goes back to the buyer. The transfer to {payment.sellerName ?? 'the seller'} is reversed and the
            platform fee is returned in proportion. This cannot be undone.
          </p>
          <dl className="summary">
            <div>
              <dt>Payment total</dt>
              <dd>{money(payment.total, payment.currency)}</dd>
            </div>
            <div>
              <dt>Already refunded</dt>
              <dd>{money(payment.amountRefunded + pending, payment.currency)}</dd>
            </div>
            <div className="summary-total">
              <dt>Refundable</dt>
              <dd>{money(refundable, payment.currency)}</dd>
            </div>
          </dl>
          <div className="field">
            <span className="field-label" aria-hidden="true">
              Amount to refund
            </span>
            <div className={`money-input ${error ? 'invalid' : ''}`}>
              <span aria-hidden="true">$</span>
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit();
                }}
                aria-label="Refund amount"
                aria-invalid={error !== null}
                inputMode="decimal"
                autoFocus
              />
            </div>
            {error && <FieldError>{error}</FieldError>}
          </div>
        </Dialog>
      )}
    </>
  );
}

function DisputesTab() {
  const { data, error } = useData(() => api<Dispute[]>('/api/admin/disputes'));
  const fresh = useFresh(data ? data.map((d) => d.id) : null);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <SkeletonTable rows={3} cols={6} />;
  if (data.length === 0)
    return (
      <Empty icon="shield">
        No disputes. With destination charges the platform pays for these, so watch this list.
      </Empty>
    );
  return (
    <div className="card flush">
      <div className="table-wrap">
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
              <tr key={d.id} className={fresh.has(d.id) ? 'row-new' : ''}>
                <td>{date(d.createdAt)}</td>
                <td>
                  <Mono>{d.id}</Mono>
                </td>
                <td>{d.sellerName}</td>
                <td className="cap">{d.reason.replace(/_/g, ' ')}</td>
                <td className="num strong">{money(d.amount, d.currency)}</td>
                <td>
                  <Badge status={d.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
  const fresh = useFresh(data ? data.transactions.map((t) => String(t.id)) : null);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data)
    return (
      <div className="grid-ledger">
        <SkeletonTable rows={6} cols={2} />
        <SkeletonTable rows={8} cols={3} />
      </div>
    );
  const c = summary?.currency ?? 'usd';
  const accountLabel = labelFor(data.labels);
  return (
    <div className="grid-ledger">
      <div className="card flush sticky-col">
        <div className="card-head">
          <h3>Account balances</h3>
          <p className="help">Positive means money sits in (or went to) the account. Every row sums to zero.</p>
        </div>
        <table className="table compact">
          <tbody>
            {data.balances.map((b) => (
              <tr key={b.account}>
                <td>
                  {accountLabel(b.account)}
                  <div className="muted tiny clip" title={b.account}>
                    <Mono>{b.account}</Mono>
                  </div>
                </td>
                <td className={`num ${b.balance < 0 ? 'neg' : ''}`}>
                  <Money value={b.balance} currency={c} />
                </td>
              </tr>
            ))}
            <tr className="total-row">
              <td>
                Trial balance
                {data.trialBalance === 0 && (
                  <span className="delta delta-pos">
                    <Icon name="check" size={12} />
                    Balanced
                  </span>
                )}
              </td>
              <td className="num">{money(data.trialBalance, c)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      {data.transactions.length === 0 ? (
        <Empty icon="scale">No ledger transactions yet.</Empty>
      ) : (
        <div className="card flush">
          <div className="table-wrap">
            <table className="table compact">
              <thead>
                <tr>
                  <th>Transaction</th>
                  <th>Account</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              {data.transactions.map((t) => (
                <tbody key={t.id} className={`tx ${fresh.has(String(t.id)) ? 'row-new' : ''}`}>
                  {t.entries.map((e, i) => (
                    <tr key={`${t.id}-${e.account}`}>
                      {i === 0 && (
                        <td rowSpan={t.entries.length} className="tx-desc">
                          <div>{t.description}</div>
                          <div className="muted tiny">
                            <Mono>{t.idempotencyKey}</Mono> · {t.refType} · {date(t.occurredAt)}
                          </div>
                        </td>
                      )}
                      <td>{accountLabel(e.account)}</td>
                      <td className={`num ${e.amount < 0 ? 'neg' : 'pos'}`}>{money(e.amount, t.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function ReconciliationTab() {
  const { data, error } = useData(() => api<Reconciliation>('/api/admin/reconciliation'));
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <SkeletonTable rows={4} cols={4} />;
  return (
    <>
      <Notice kind={data.matched ? 'success' : 'warn'}>
        {data.matched
          ? 'Every ledger balance matches the balance Stripe reports for the same account.'
          : 'Some balances differ. In test mode this can be activity outside this app, or webhooks still in flight.'}
      </Notice>
      <div className="card flush">
        <div className="table-wrap">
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
      </div>
    </>
  );
}

function WebhooksTab() {
  const { data, error, reload } = useData(() => api<InboxRow[]>('/api/admin/webhooks'));
  const fresh = useFresh(data ? data.map((e) => e.id) : null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const toast = useToast();
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <SkeletonTable rows={8} cols={5} />;
  if (data.length === 0) return <Empty icon="webhook">No events received yet.</Empty>;
  const retry = async (id: string) => {
    setRetrying(id);
    try {
      await api(`/api/admin/webhooks/${id}/retry`, {});
      toast('success', 'Retry queued.');
      setTimeout(reload, 300);
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setRetrying(null);
    }
  };
  return (
    <div className="card flush">
      <div className="table-wrap">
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
              <tr key={e.id} className={fresh.has(e.id) ? 'row-new' : ''}>
                <td className="nowrap">{date(e.received_at)}</td>
                <td>
                  <div className="mono small">{e.type}</div>
                  <div className="muted tiny mono">{e.id}</div>
                  {e.last_error && <div className="error tiny">{e.last_error}</div>}
                </td>
                <td>{e.account ? <Mono>{e.account}</Mono> : <span className="muted">platform</span>}</td>
                <td>
                  <span className="badges">
                    <Badge status={e.status} />{' '}
                    {e.status === 'failed' && (
                      <Button
                        variant="secondary"
                        size="sm"
                        icon="retry"
                        loading={retrying === e.id}
                        onClick={() => retry(e.id)}
                      >
                        Retry
                      </Button>
                    )}
                  </span>
                </td>
                <td className="num">{e.attempts}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
