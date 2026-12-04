import { useState } from 'react';
import { api } from '../api';
import { Notice } from '../components';
import { money } from '../format';
import { useData } from '../hooks';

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
      <div className="hosted-tag">Fake Stripe Checkout (demo mode)</div>
      {error && <Notice kind="error">{error}</Notice>}
      {s && (
        <div className="hosted-grid">
          <section className="hosted-summary">
            <a className="muted small" href={s.cancelUrl}>
              Back
            </a>
            <p className="muted">Pay {s.sellerName}</p>
            <div className="hosted-total">{money(s.amountTotal, s.currency)}</div>
            <ul className="lines">
              {s.lineItems.map((l) => (
                <li key={l.name}>
                  <span>{l.name}</span>
                  <span>{money(l.amount, s.currency)}</span>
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
                  <input value="4242 4242 4242 4242" readOnly aria-describedby="card-note" />
                </label>
                <div className="split">
                  <input value="12 / 34" readOnly aria-label="Expiry" />
                  <input value="123" readOnly aria-label="CVC" />
                </div>
                <p id="card-note" className="muted tiny">
                  These fields are fixed. Nothing you type here is sent anywhere. In test mode the real Stripe page
                  collects card details and they never reach your server.
                </p>
                {payError && <Notice kind="error">{payError}</Notice>}
                <button className="btn btn-block btn-pay" onClick={pay} disabled={busy}>
                  {busy ? 'Processing...' : `Pay ${money(s.amountTotal, s.currency)}`}
                </button>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
