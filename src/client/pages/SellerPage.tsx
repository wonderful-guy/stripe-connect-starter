import { useMemo, useState, type FormEvent } from 'react';
import { api, type AppConfig } from '../api';
import { FieldError, Notice } from '../components';
import { money, parseMoney } from '../format';
import { newKey, useData, useSlider } from '../hooks';
import { Link } from '../router';
import { Avatar, Button, Icon, LoadingLabel, Money, Skeleton } from '../ui';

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
  const tips = useSlider<HTMLDivElement>(`${tipPct}-${seller ? 1 : 0}`);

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
  if (!seller)
    return (
      <div className="pay-layout">
        <LoadingLabel>Loading seller</LoadingLabel>
        <div className="card pay-card" aria-hidden="true">
          <div className="pay-head">
            <Skeleton w={56} h={56} r="50%" />
            <div className="skeleton-stack" style={{ flex: 1 }}>
              <Skeleton w="50%" h={20} />
              <Skeleton w="75%" />
            </div>
          </div>
          <Skeleton h={56} r={12} />
          <Skeleton h={40} r={999} />
          <Skeleton h={90} r={12} />
          <Skeleton h={48} r={10} />
        </div>
      </div>
    );

  const amountInvalid = amount === null;
  const tooSmall = !amountInvalid && total < 50;

  return (
    <div className="pay-layout">
      <form className="card pay-card" onSubmit={pay} noValidate>
        <div className="pay-head">
          <Avatar name={seller.name} size="lg" />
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
          <div className={`money-input money-input-lg ${amountInvalid || tooSmall ? 'invalid' : ''}`}>
            <span aria-hidden="true">$</span>
            <input
              inputMode="decimal"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              aria-invalid={amountInvalid || tooSmall}
              aria-describedby="amount-help"
              autoComplete="off"
            />
          </div>
          {amountInvalid ? (
            <FieldError id="amount-help">Enter an amount like 12.50. Minimum $0.50.</FieldError>
          ) : (
            <span id="amount-help" className={tooSmall ? 'field-error' : 'help'}>
              {tooSmall && <Icon name="alert" size={14} />}
              Minimum $0.50.
            </span>
          )}
        </label>

        <fieldset>
          <legend>Tip</legend>
          <div className="segmented" ref={tips.ref}>
            <span className="slider" style={tips.style} aria-hidden="true" />
            {TIPS.map((p) => (
              <button
                type="button"
                key={p}
                className={`chip ${tipPct === p ? 'on' : ''}`}
                data-active={tipPct === p}
                onClick={() => setTipPct(p)}
                aria-pressed={tipPct === p}
              >
                {p === 0 ? 'No tip' : `${p}%`}
              </button>
            ))}
            <button
              type="button"
              className={`chip ${tipPct === 'custom' ? 'on' : ''}`}
              data-active={tipPct === 'custom'}
              onClick={() => setTipPct('custom')}
              aria-pressed={tipPct === 'custom'}
            >
              Custom
            </button>
          </div>
          {tipPct === 'custom' && (
            <div className="money-input reveal">
              <span aria-hidden="true">$</span>
              <input
                inputMode="decimal"
                value={customTip}
                onChange={(e) => setCustomTip(e.target.value)}
                aria-label="Custom tip"
                placeholder="5.00"
                autoFocus
              />
            </div>
          )}
        </fieldset>

        <dl className="summary">
          <div>
            <dt>Amount</dt>
            <dd>
              <Money value={amount ?? 0} currency={currency} />
            </dd>
          </div>
          <div>
            <dt>Tip</dt>
            <dd>
              <Money value={tip} currency={currency} />
            </dd>
          </div>
          <div className="summary-total">
            <dt>Total</dt>
            <dd>
              <Money value={total} currency={currency} />
            </dd>
          </div>
        </dl>

        {submitError && <Notice kind="error">{submitError}</Notice>}
        <Button
          size="lg"
          block
          icon="lock"
          loading={busy}
          disabled={amount === null || total < 50 || !seller.acceptsPayments}
        >
          {busy ? 'Opening checkout...' : `Pay ${money(total, currency)}`}
        </Button>
        <p className="help center">
          Card details are entered on {config?.mode === 'demo' ? 'the fake' : "Stripe's"} hosted checkout page. They
          never touch this server.
        </p>
      </form>
    </div>
  );
}
