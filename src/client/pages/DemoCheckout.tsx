import { useState } from 'react';
import { api } from '../api';
import { Notice } from '../components';
import { money } from '../format';
import { useData } from '../hooks';
import { Button, Icon, Skeleton } from '../ui';

interface FakeSession {
  id: string;
  status: string;
  amountTotal: number;
  currency: string;
  lineItems: Array<{ name: string; amount: number }>;
  sellerName: string;
  cancelUrl: string;
}

/** Stands in for Stripe's hosted Checkout page in demo mode. */
export function DemoCheckout({ sessionId }: { sessionId: string }) {
  const { data: s, error } = useData(
    () => api<FakeSession>(`/api/demo/checkout/${encodeURIComponent(sessionId)}`),
    [sessionId],
  );
  const [busy, setBusy] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  const pay = async () => {
    setBusy(true);
    setPayError(null);
    try {
      const { redirectUrl } = await api<{ redirectUrl: string }>(`/api/demo/checkout/${sessionId}/pay`, {});
      window.location.href = redirectUrl;
    } catch (e) {
      setPayError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="hosted">
      <div className="hosted-bar">
        <span className="hosted-tag">
          <span className="mode-dot" aria-hidden="true" />
          Fake Stripe Checkout (demo mode)
        </span>
      </div>
      {error && (
        <div className="hosted-narrow">
          <Notice kind="error">{error}</Notice>
        </div>
      )}
      {!s && !error && (
        <div className="hosted-grid" aria-hidden="true">
          <div className="skeleton-stack">
            <Skeleton w="30%" />
            <Skeleton w="55%" h={40} r={10} />
            <Skeleton h={90} r={12} />
          </div>
          <div className="card hosted-form">
            <Skeleton h={40} r={8} />
            <Skeleton h={40} r={8} />
            <Skeleton h={40} r={8} />
            <Skeleton h={48} r={10} />
          </div>
        </div>
      )}
      {s && (
        <div className="hosted-grid page">
          <section className="hosted-summary">
            <a className="back-link" href={s.cancelUrl}>
              <Icon name="arrowLeft" size={14} />
              Back
            </a>
            <p className="muted">Pay {s.sellerName}</p>
            <div className="hosted-total">{money(s.amountTotal, s.currency)}</div>
            <ul className="lines">
              {s.lineItems.map((l) => (
                <li key={l.name}>
                  <span>{l.name}</span>
                  <span className="num">{money(l.amount, s.currency)}</span>
                </li>
              ))}
            </ul>
          </section>
          <section className="hosted-form card">
            {s.status !== 'open' ? (
              <Notice kind="warn">This checkout is {s.status}.</Notice>
            ) : (
              <>
                <label>
                  Email
                  <input value="buyer@example.com" readOnly />
                </label>
                <label>
                  Card information
                  <input value="4242 4242 4242 4242" readOnly aria-describedby="card-note" className="mono-input" />
                </label>
                <div className="split">
                  <input value="12 / 34" readOnly aria-label="Expiry" className="mono-input" />
                  <input value="123" readOnly aria-label="CVC" className="mono-input" />
                </div>
                <p id="card-note" className="help">
                  These fields are fixed. Nothing you type here is sent anywhere. In test mode the real Stripe page
                  collects card details and they never reach your server.
                </p>
                {payError && <Notice kind="error">{payError}</Notice>}
                <Button variant="dark" size="lg" block icon="lock" className="btn-pay" onClick={pay} loading={busy}>
                  {busy ? 'Processing...' : `Pay ${money(s.amountTotal, s.currency)}`}
                </Button>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
