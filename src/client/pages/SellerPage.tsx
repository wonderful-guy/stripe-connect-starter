import { useMemo, useState, type FormEvent } from 'react';
import { api, type AppConfig } from '../api';
import { Notice } from '../components';
import { money, parseMoney } from '../format';
import { newKey, useData } from '../hooks';
import { initials } from './Home';

interface PublicSeller {
  slug: string;
  name: string;
  headline: string;
  acceptsPayments: boolean;
}

const TIPS = [0, 10, 15, 20];

export function SellerPage({ slug, canceled }: { slug: string; canceled: boolean }) {
  const { data: seller, error } = useData(
    () => api<PublicSeller>(`/api/public/sellers/${encodeURIComponent(slug)}`),
    [slug],
  );
  const { data: config } = useData(() => api<AppConfig>('/api/config'));
  const [amountText, setAmountText] = useState('40.00');
  const [tipPct, setTipPct] = useState<number | 'custom'>(15);
  const [customTip, setCustomTip] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // One key per visit to this page: a double click reuses the same Checkout Session.
  const [clientKey] = useState(newKey);

  const currency = config?.currency ?? 'usd';
  const amount = parseMoney(amountText);
  const tip = useMemo(() => {
    if (amount === null) return 0;
    if (tipPct === 'custom') return parseMoney(customTip || '0') ?? 0;
    return Math.round((amount * tipPct) / 100);
  }, [amount, tipPct, customTip]);
  const total = (amount ?? 0) + tip;

  const pay = async (e: FormEvent) => {
    e.preventDefault();
    if (amount === null) return;
    setBusy(true);
    setSubmitError(null);
    try {
      const { url } = await api<{ url: string }>('/api/checkout', { sellerSlug: slug, amount, tip, clientKey });
      window.location.href = url;
    } catch (err) {
      setSubmitError((err as Error).message);
      setBusy(false);
    }
  };

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!seller) return <p className="muted">Loading...</p>;

  return (
    <div className="pay-layout">
      <form className="card pay-card" onSubmit={pay}>
        <div className="pay-head">
          <div className="avatar avatar-lg" aria-hidden="true">
            {initials(seller.name)}
          </div>
          <div>
            <h1>{seller.name}</h1>
            <p className="muted">{seller.headline}</p>
          </div>
        </div>

        {canceled && <Notice kind="warn">Checkout was canceled. You were not charged.</Notice>}
        {!seller.acceptsPayments && (
          <Notice kind="warn">{seller.name} has not finished Stripe onboarding yet, so payments are turned off.</Notice>
        )}

        <label>
          Amount
          <div className="money-input">
            <span>$</span>
            <input
              inputMode="decimal"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              aria-invalid={amount === null}
              aria-describedby="amount-help"
            />
          </div>
          <span id="amount-help" className="muted tiny">
            Minimum $0.50.
          </span>
        </label>

        <fieldset>
          <legend>Tip</legend>
          <div className="chips">
            {TIPS.map((p) => (
              <button
                type="button"
                key={p}
                className={`chip ${tipPct === p ? 'on' : ''}`}
                onClick={() => setTipPct(p)}
                aria-pressed={tipPct === p}
              >
                {p === 0 ? 'No tip' : `${p}%`}
              </button>
            ))}
            <button
              type="button"
              className={`chip ${tipPct === 'custom' ? 'on' : ''}`}
              onClick={() => setTipPct('custom')}
              aria-pressed={tipPct === 'custom'}
            >
              Custom
            </button>
          </div>
          {tipPct === 'custom' && (
            <div className="money-input">
              <span>$</span>
              <input
                inputMode="decimal"
                value={customTip}
                onChange={(e) => setCustomTip(e.target.value)}
                aria-label="Custom tip"
                placeholder="5.00"
              />
            </div>
          )}
        </fieldset>

        <dl className="summary">
          <div>
            <dt>Amount</dt>
            <dd>{money(amount ?? 0, currency)}</dd>
          </div>
          <div>
            <dt>Tip</dt>
            <dd>{money(tip, currency)}</dd>
          </div>
          <div className="summary-total">
            <dt>Total</dt>
            <dd>{money(total, currency)}</dd>
          </div>
        </dl>

        {submitError && <Notice kind="error">{submitError}</Notice>}
        <button className="btn btn-block" disabled={busy || amount === null || total < 50 || !seller.acceptsPayments}>
          {busy ? 'Opening checkout...' : `Pay ${money(total, currency)}`}
        </button>
        <p className="muted tiny center">
          Card details are entered on {config?.mode === 'demo' ? 'the fake' : "Stripe's"} hosted checkout page. They
          never touch this server.
        </p>
      </form>
    </div>
  );
}
