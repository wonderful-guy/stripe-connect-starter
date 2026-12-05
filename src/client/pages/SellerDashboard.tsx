import { useState } from 'react';
import { api, type AppConfig, type OnboardingStatus, type Payment, type SellerDashboard as Dashboard } from '../api';
import { Badge, DisputeBadge, Empty, Mono, Notice, Stat } from '../components';
import { date, money, statusLabel } from '../format';
import { useData, useFresh, useSort } from '../hooks';
import { Link } from '../router';
import {
  Avatar,
  Bars,
  Button,
  Icon,
  LoadingLabel,
  Money,
  Skeleton,
  SkeletonStats,
  SkeletonTable,
  SortTh,
  type BarDatum,
} from '../ui';

export function SellerDashboard({ id, returned }: { id: string; returned: boolean }) {
  const { data, error } = useData(() => api<Dashboard>(`/api/sellers/${encodeURIComponent(id)}`), [id]);
  const { data: config } = useData(() => api<AppConfig>('/api/config'));
  const [busy, setBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const freshPayments = useFresh(data ? data.payments.map((p) => p.id) : null);
  const freshPayouts = useFresh(data ? data.payouts.map((p) => p.id) : null);

  if (error)
    return (
      <div className="narrow">
        <Notice kind="error">{error}</Notice>
        <Link className="btn btn-secondary" href="/">
          <Icon name="arrowLeft" />
          <span>Back to the marketplace</span>
        </Link>
      </div>
    );
  if (!data)
    return (
      <>
        <LoadingLabel>Loading seller dashboard</LoadingLabel>
        <div className="page-head" aria-hidden="true">
          <div className="skeleton-stack" style={{ width: 280 }}>
            <Skeleton w="60%" h={26} />
            <Skeleton w="90%" />
          </div>
        </div>
        <SkeletonStats count={5} />
        <SkeletonTable rows={5} cols={6} />
      </>
    );
  const { seller, totals } = data;
  const cur = config?.currency ?? 'usd';
  const stripeTotal = data.stripeBalance ? data.stripeBalance.available + data.stripeBalance.pending : null;

  const startOnboarding = async () => {
    setBusy(true);
    setLinkError(null);
    try {
      const { url } = await api<{ url: string }>(`/api/sellers/${seller.id}/onboarding-link`, {});
      window.location.href = url;
    } catch (e) {
      setLinkError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div className="page-title">
          <Avatar name={seller.name} size="lg" />
          <div>
            <h1>{seller.name}</h1>
            <p className="sub">
              Connected account <Mono>{seller.stripeAccountId ?? 'not created yet'}</Mono>
            </p>
          </div>
        </div>
        <div className="row-gap">
          <Badge status={seller.onboardingStatus} />
          <Link className="btn btn-secondary btn-sm" href={`/s/${seller.slug}`}>
            <span>Public page</span>
            <Icon name="arrowRight" size={14} />
          </Link>
        </div>
      </div>

      {seller.onboardingStatus !== 'active' && (
        <div className={`card onboarding ${seller.onboardingStatus === 'rejected' ? 'onboarding-rejected' : ''}`}>
          <div className="onboarding-main">
            <OnboardingSteps status={seller.onboardingStatus} />
            <h2>
              {seller.onboardingStatus === 'pending'
                ? 'Stripe is reviewing your details'
                : 'Finish onboarding to get paid'}
            </h2>
            <p className="muted">
              {returned
                ? 'Welcome back. Your status updates when Stripe sends account.updated, not when you return here.'
                : 'Stripe collects identity and bank details on its hosted form. This app never sees them.'}
              {seller.requirementsDue > 0 &&
                ` ${seller.requirementsDue} item${seller.requirementsDue === 1 ? '' : 's'} due.`}
            </p>
            {linkError && <Notice kind="error">{linkError}</Notice>}
          </div>
          {seller.onboardingStatus !== 'rejected' && (
            <Button
              variant={seller.onboardingStatus === 'pending' ? 'secondary' : 'primary'}
              onClick={startOnboarding}
              loading={busy}
            >
              {busy
                ? 'Opening Stripe...'
                : seller.onboardingStatus === 'pending'
                ? 'Update details'
                : 'Continue onboarding'}
            </Button>
          )}
        </div>
      )}

      <div className="stats stagger">
        <Stat
          accent
          icon="wallet"
          label="Stripe balance"
          value={stripeTotal !== null ? <Money value={stripeTotal} currency={cur} countUp /> : '-'}
          hint={
            data.stripeBalance ? `${money(data.stripeBalance.pending, cur)} pending` : data.balanceError ?? undefined
          }
        />
        <Stat
          icon="scale"
          label="Ledger balance"
          value={
            <span className={data.ledgerBalance < 0 ? 'neg' : undefined}>
              <Money value={data.ledgerBalance} currency={cur} countUp />
            </span>
          }
          hint={
            stripeTotal !== null && stripeTotal === data.ledgerBalance ? (
              <span className="delta delta-pos">
                <Icon name="check" size={12} />
                Matches Stripe
              </span>
            ) : (
              'Compare on the admin page'
            )
          }
        />
        <Stat
          icon="card"
          label="Gross"
          value={<Money value={totals.gross} currency={cur} countUp />}
          hint={`${money(totals.tips, cur)} in tips`}
        />
        <Stat
          icon="refund"
          label="Platform fees"
          value={<Money value={totals.fees} currency={cur} countUp />}
          hint="Net of fee refunds"
        />
        <Stat icon="bank" label="Paid out" value={<Money value={totals.paidOut} currency={cur} countUp />} />
      </div>

      <section>
        <div className="section-head">
          <h2>Payments</h2>
          <span className="count-pill">{data.payments.length}</span>
        </div>
        {data.payments.length === 0 ? (
          <Empty
            icon="card"
            action={
              <Link className="btn btn-secondary btn-sm" href={`/s/${seller.slug}`}>
                <span>Open public page</span>
              </Link>
            }
          >
            No payments yet. Share your public page to get paid.
          </Empty>
        ) : (
          <>
            {data.payments.length >= 4 && (
              <div className="card chart-card">
                <div className="chart-head">
                  <h3>Recent payments</h3>
                  <ChartLegend />
                </div>
                <Bars data={paymentBars(data.payments)} format={(v) => money(v, cur)} />
              </div>
            )}
            <PaymentsTable payments={data.payments} fresh={freshPayments} />
          </>
        )}
      </section>

      <section>
        <div className="section-head">
          <h2>Payouts</h2>
          <span className="count-pill">{data.payouts.length}</span>
        </div>
        {data.payouts.length === 0 ? (
          <Empty icon="bank">No payouts yet. Stripe pays out your balance on its schedule.</Empty>
        ) : (
          <div className="card flush">
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Created</th>
                    <th>Payout</th>
                    <th className="num">Amount</th>
                    <th>Arrives</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.payouts.map((p) => (
                    <tr key={p.id} className={freshPayouts.has(p.id) ? 'row-new' : ''}>
                      <td>{date(p.createdAt)}</td>
                      <td>
                        <Mono>{p.id}</Mono>
                      </td>
                      <td className="num strong">{money(p.amount, p.currency)}</td>
                      <td>{p.arrivalDate ? date(p.arrivalDate) : '-'}</td>
                      <td>
                        <Badge status={p.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </>
  );
}

const STEP_LABELS = ['Account created', 'Details submitted', 'Ready for payments'];

/** Shows where the seller is in onboarding. The status itself comes from webhooks. */
function OnboardingSteps({ status }: { status: OnboardingStatus }) {
  const done = status === 'active' ? 3 : status === 'pending' ? 2 : 1;
  return (
    <ol className="progress-steps" aria-label="Onboarding progress">
      {STEP_LABELS.map((label, i) => (
        <li
          key={label}
          className={i < done ? 'done' : i === done ? 'current' : ''}
          aria-current={i === done ? 'step' : undefined}
        >
          <span className="progress-dot" aria-hidden="true">
            {i < done ? <Icon name="check" size={12} /> : i + 1}
          </span>
          {label}
        </li>
      ))}
    </ol>
  );
}

export function ChartLegend() {
  return (
    <ul className="legend" aria-hidden="true">
      <li className="legend-accent">Paid</li>
      <li className="legend-warn">Pending</li>
      <li className="legend-neg">Refunded or disputed</li>
    </ul>
  );
}

/** One bar per payment, oldest on the left. Expired and failed checkouts are left out. */
export function paymentBars(payments: Payment[]): BarDatum[] {
  return payments
    .filter((p) => p.status !== 'expired' && p.status !== 'failed')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-24)
    .map((p) => ({
      id: p.id,
      value: p.total,
      label: `${p.sellerName ? `${p.sellerName}, ` : ''}${date(p.createdAt)}`,
      detail: p.disputeStatus && p.disputeStatus !== 'won' ? 'Disputed' : statusLabel[p.status] ?? p.status,
      tone:
        p.status === 'pending'
          ? 'warn'
          : p.status === 'refunded' || p.status === 'partially_refunded' || (p.disputeStatus && p.disputeStatus !== 'won')
          ? 'neg'
          : 'accent',
    }));
}

function PaymentsTable({ payments, fresh }: { payments: Payment[]; fresh: Set<string> }) {
  const rows = payments.map((p) => {
    const feeBack = (p.refunds ?? []).reduce((s, r) => s + (r.applicationFeeRefund ?? 0), 0);
    const reversed = (p.refunds ?? []).reduce((s, r) => s + (r.transferReversal ?? 0), 0);
    const keep = p.status === 'expired' || p.status === 'failed' ? 0 : p.total - p.applicationFee - reversed + feeBack;
    return { p, feeBack, keep };
  });
  const { sorted, sort, toggle } = useSort(
    rows,
    {
      date: (r) => r.p.createdAt,
      total: (r) => r.p.total,
      keep: (r) => r.keep,
    },
    { key: 'date', dir: 'desc' },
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
              <SortTh id="total" sort={sort} onSort={toggle} num>
                Total
              </SortTh>
              <th className="num">Tip</th>
              <th className="num">Platform fee</th>
              <th className="num">Refunded</th>
              <SortTh id="keep" sort={sort} onSort={toggle} num>
                You keep
              </SortTh>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map(({ p, feeBack, keep }) => (
              <tr key={p.id} className={fresh.has(p.id) ? 'row-new' : ''}>
                <td>{date(p.createdAt)}</td>
                <td className="num">{money(p.total, p.currency)}</td>
                <td className="num">{money(p.tip, p.currency)}</td>
                <td className="num">{money(p.applicationFee - feeBack, p.currency)}</td>
                <td className={`num ${p.amountRefunded ? 'neg' : 'muted'}`}>
                  {p.amountRefunded ? money(p.amountRefunded, p.currency) : '-'}
                </td>
                <td className="num strong">{money(keep, p.currency)}</td>
                <td>
                  <span className="badges">
                    <Badge status={p.status} /> <DisputeBadge status={p.disputeStatus} />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
