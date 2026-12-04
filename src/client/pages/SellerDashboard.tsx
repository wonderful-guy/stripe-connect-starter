import { useState } from 'react';
import { api, type AppConfig, type SellerDashboard as Dashboard } from '../api';
import { Badge, DisputeBadge, Empty, Mono, Notice, Stat } from '../components';
import { date, money } from '../format';
import { useData } from '../hooks';
import { Link } from '../router';

export function SellerDashboard({ id, returned }: { id: string; returned: boolean }) {
  const { data, error } = useData(() => api<Dashboard>(`/api/sellers/${encodeURIComponent(id)}`), [id]);
  const { data: config } = useData(() => api<AppConfig>('/api/config'));
  const [busy, setBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <p className="muted">Loading...</p>;
  const { seller, totals } = data;
  const cur = config?.currency ?? 'usd';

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
        <div>
          <h1>{seller.name}</h1>
          <p className="muted">
            Connected account <Mono>{seller.stripeAccountId ?? 'not created yet'}</Mono>
          </p>
        </div>
        <div className="row-gap">
          <Badge status={seller.onboardingStatus} />
          <Link className="btn btn-small btn-ghost" href={`/s/${seller.slug}`}>
            Public page
          </Link>
        </div>
      </div>

      {seller.onboardingStatus !== 'active' && (
        <div className="card onboarding">
          <div>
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
            <button className="btn" onClick={startOnboarding} disabled={busy}>
              {busy
                ? 'Opening Stripe...'
                : seller.onboardingStatus === 'pending'
                ? 'Update details'
                : 'Continue onboarding'}
            </button>
          )}
        </div>
      )}

      <div className="stats">
        <Stat
          label="Stripe balance"
          value={data.stripeBalance ? money(data.stripeBalance.available + data.stripeBalance.pending, cur) : '-'}
          hint={
            data.stripeBalance ? `${money(data.stripeBalance.pending, cur)} pending` : data.balanceError ?? undefined
          }
        />
        <Stat
          label="Ledger balance"
          value={money(data.ledgerBalance, cur)}
          hint={
            data.stripeBalance && data.stripeBalance.available + data.stripeBalance.pending === data.ledgerBalance
              ? 'Matches Stripe'
              : 'Compare on the admin page'
          }
        />
        <Stat label="Gross" value={money(totals.gross, cur)} hint={`${money(totals.tips, cur)} in tips`} />
        <Stat label="Platform fees" value={money(totals.fees, cur)} hint="Net of fee refunds" />
        <Stat label="Paid out" value={money(totals.paidOut, cur)} />
      </div>

      <section>
        <h2>Payments</h2>
        {data.payments.length === 0 ? (
          <Empty>No payments yet. Share your public page to get paid.</Empty>
        ) : (
          <div className="table-wrap card flush">
            <table className="table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th className="num">Total</th>
                  <th className="num">Tip</th>
                  <th className="num">Platform fee</th>
                  <th className="num">Refunded</th>
                  <th className="num">You keep</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.payments.map((p) => {
                  const feeBack = (p.refunds ?? []).reduce((s, r) => s + (r.applicationFeeRefund ?? 0), 0);
                  const reversed = (p.refunds ?? []).reduce((s, r) => s + (r.transferReversal ?? 0), 0);
                  const keep =
                    p.status === 'expired' || p.status === 'failed'
                      ? 0
                      : p.total - p.applicationFee - reversed + feeBack;
                  return (
                    <tr key={p.id}>
                      <td>{date(p.createdAt)}</td>
                      <td className="num">{money(p.total, p.currency)}</td>
                      <td className="num">{money(p.tip, p.currency)}</td>
                      <td className="num">{money(p.applicationFee - feeBack, p.currency)}</td>
                      <td className="num">{p.amountRefunded ? money(p.amountRefunded, p.currency) : '-'}</td>
                      <td className="num strong">{money(keep, p.currency)}</td>
                      <td>
                        <Badge status={p.status} /> <DisputeBadge status={p.disputeStatus} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2>Payouts</h2>
        {data.payouts.length === 0 ? (
          <Empty>No payouts yet. Stripe pays out your balance on its schedule.</Empty>
        ) : (
          <div className="table-wrap card flush">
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
                  <tr key={p.id}>
                    <td>{date(p.createdAt)}</td>
                    <td>
                      <Mono>{p.id}</Mono>
                    </td>
                    <td className="num">{money(p.amount, p.currency)}</td>
                    <td>{p.arrivalDate ? date(p.arrivalDate) : '-'}</td>
                    <td>
                      <Badge status={p.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
