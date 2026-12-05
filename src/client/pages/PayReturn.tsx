import { useEffect, useState } from 'react';
import { api, type Payment } from '../api';
import { Notice } from '../components';
import { money } from '../format';
import { Link } from '../router';
import { Icon } from '../ui';

/**
 * Stripe redirects the buyer here after Checkout. The redirect proves nothing
 * (anyone can open this URL), so the page waits until the webhook has marked
 * the payment as paid on the server.
 */
export function PayReturn({ sessionId }: { sessionId: string | null }) {
  const [payment, setPayment] = useState<Payment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    if (!sessionId) return;
    let stop = false;
    const started = Date.now();
    const tick = async () => {
      try {
        const p = await api<Payment>(`/api/checkout-sessions/${encodeURIComponent(sessionId)}`);
        if (stop) return;
        setPayment(p);
        if (p.status !== 'pending') return;
      } catch (e) {
        if (!stop) setError((e as Error).message);
        return;
      }
      if (Date.now() - started > 30_000) setGaveUp(true);
      else setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [sessionId]);

  if (!sessionId || error)
    return (
      <div className="narrow">
        <Notice kind="error">{error ?? 'Missing session_id.'}</Notice>
        <Link className="btn btn-secondary" href="/">
          <Icon name="arrowLeft" />
          <span>Back to the marketplace</span>
        </Link>
      </div>
    );

  const confirmed =
    payment && payment.status !== 'pending' && payment.status !== 'expired' && payment.status !== 'failed';
  return (
    <div className="pay-layout">
      <div className="card pay-card center" aria-live="polite">
        {!confirmed && !gaveUp && (
          <div className="state">
            <div className="pulse-ring" aria-hidden="true">
              <div className="spinner" />
            </div>
            <h1>Confirming your payment</h1>
            <p className="muted">Waiting for Stripe's webhook. The redirect alone is not proof of payment.</p>
          </div>
        )}
        {!confirmed && gaveUp && (
          <div className="state">
            <div className="state-icon state-warn" aria-hidden="true">
              <Icon name="clock" size={28} />
            </div>
            <h1>Still waiting</h1>
            <p className="muted">
              The webhook has not arrived yet. If you are in test mode, check that{' '}
              <code className="mono">stripe listen</code> is running.
            </p>
          </div>
        )}
        {confirmed && payment && (
          <div className="state">
            <svg className="check" viewBox="0 0 48 48" aria-hidden="true">
              <circle cx="24" cy="24" r="24" />
              <path d="M14 25l7 7 13-15" pathLength="1" />
            </svg>
            <h1>Payment confirmed</h1>
            <p className="muted">
              {money(payment.total, payment.currency)} to {payment.sellerName}. Confirmed by webhook.
            </p>
            <dl className="summary left receipt">
              <div>
                <dt>Amount</dt>
                <dd>{money(payment.amount, payment.currency)}</dd>
              </div>
              <div>
                <dt>Tip</dt>
                <dd>{money(payment.tip, payment.currency)}</dd>
              </div>
              <div className="summary-total">
                <dt>Total</dt>
                <dd>{money(payment.total, payment.currency)}</dd>
              </div>
            </dl>
            <p className="help">
              Reference <code className="mono">{payment.paymentIntentId}</code>
            </p>
          </div>
        )}
        <Link className="btn btn-secondary" href={payment?.sellerSlug ? `/s/${payment.sellerSlug}` : '/'}>
          <Icon name="arrowLeft" />
          <span>Back</span>
        </Link>
      </div>
    </div>
  );
}
