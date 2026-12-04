import { useState, type FormEvent } from 'react';
import { api, type AppConfig, type Seller } from '../api';
import { Badge, Empty, Notice } from '../components';
import { useData } from '../hooks';
import { Link, navigate } from '../router';

export function Home() {
  const { data: sellers, error } = useData(() => api<Seller[]>('/api/sellers'));
  const { data: config } = useData(() => api<AppConfig>('/api/config'));

  return (
    <>
      <section className="hero">
        <h1>A marketplace on Stripe Connect</h1>
        <p className="lead">
          Sellers onboard with Stripe, buyers pay them, the platform keeps a fee. Every money movement lands in a
          double-entry ledger that you can reconcile against Stripe.
        </p>
        <ol className="steps">
          <li>
            <strong>Onboard</strong> a seller with a Stripe-hosted Account Link.
          </li>
          <li>
            <strong>Pay</strong> them through Checkout. Destination charge plus application fee.
          </li>
          <li>
            <strong>Confirm</strong> by webhook only, then refund, dispute and pay out.
          </li>
        </ol>
        {config && (
          <p className="muted small">
            Platform fee: {config.fee.bps / 100}%{config.fee.fixed ? ` + ${config.fee.fixed} cents` : ''}
            {config.fee.onTips ? ', tips included.' : ', tips go to the seller in full.'}
          </p>
        )}
      </section>

      <div className="grid-2">
        <section>
          <h2>Sellers</h2>
          {error && <Notice kind="error">{error}</Notice>}
          {sellers && sellers.length === 0 && <Empty>No sellers yet. Add the first one.</Empty>}
          <div className="seller-list">
            {sellers?.map((s) => (
              <article className="card seller-card" key={s.id}>
                <div className="avatar" aria-hidden="true">
                  {initials(s.name)}
                </div>
                <div className="seller-main">
                  <div className="seller-title">
                    <h3>{s.name}</h3>
                    <Badge status={s.onboardingStatus} />
                  </div>
                  <p className="muted">{s.headline || 'No headline yet'}</p>
                  <div className="row-gap">
                    <Link className="btn btn-small" href={`/s/${s.slug}`}>
                      Pay {s.name.split(' ')[0]}
                    </Link>
                    <Link className="btn btn-small btn-ghost" href={`/sellers/${s.id}`}>
                      Seller dashboard
                    </Link>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
        <section>
          <h2>Become a seller</h2>
          <SignupForm />
        </section>
      </div>
    </>
  );
}

function SignupForm() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [headline, setHeadline] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const seller = await api<Seller>('/api/sellers', { name, email, headline });
      navigate(`/sellers/${seller.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form className="card form" onSubmit={submit}>
      <p className="muted small">
        Creates a connected account (Accounts v2, recipient configuration) and takes you to the seller dashboard to
        start onboarding.
      </p>
      <label>
        Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          minLength={2}
          maxLength={80}
          autoComplete="name"
        />
      </label>
      <label>
        Email
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
      </label>
      <label>
        <span>
          What you offer <span className="muted">(optional)</span>
        </span>
        <input
          value={headline}
          onChange={(e) => setHeadline(e.target.value)}
          maxLength={140}
          placeholder="Guitar lessons, house cleaning..."
        />
      </label>
      {error && <Notice kind="error">{error}</Notice>}
      <button className="btn" disabled={busy}>
        {busy ? 'Creating account...' : 'Create seller account'}
      </button>
    </form>
  );
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}
