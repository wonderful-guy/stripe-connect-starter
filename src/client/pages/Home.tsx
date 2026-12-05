import { useState, type FormEvent } from 'react';
import { api, type AppConfig, type Seller } from '../api';
import { Badge, Empty, Notice } from '../components';
import { useData } from '../hooks';
import { Link, navigate } from '../router';
import { Avatar, Button, Icon, LoadingLabel, Skeleton, type IconName } from '../ui';

const STEPS: Array<{ icon: IconName; title: string; text: string }> = [
  { icon: 'user', title: 'Onboard', text: 'a seller with a Stripe-hosted Account Link.' },
  { icon: 'card', title: 'Pay', text: 'them through Checkout. Destination charge plus application fee.' },
  { icon: 'webhook', title: 'Confirm', text: 'by webhook only, then refund, dispute and pay out.' },
];

export function Home() {
  const { data: sellers, error } = useData(() => api<Seller[]>('/api/sellers'));
  const { data: config } = useData(() => api<AppConfig>('/api/config'));

  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <h1>A marketplace on Stripe Connect</h1>
          <p className="lead">
            Sellers onboard with Stripe, buyers pay them, the platform keeps a fee. Every money movement lands in a
            double-entry ledger that you can reconcile against Stripe.
          </p>
          <div className="hero-actions">
            {config && (
              <span className="fee-pill">
                <Icon name="wallet" size={14} />
                Platform fee: {config.fee.bps / 100}%{config.fee.fixed ? ` + ${config.fee.fixed} cents` : ''}
                {config.fee.onTips ? ', tips included.' : ', tips go to the seller in full.'}
              </span>
            )}
          </div>
        </div>
        <ol className="steps stagger">
          {STEPS.map((s, i) => (
            <li key={s.title} style={{ ['--i' as string]: i }}>
              <span className="step-icon" aria-hidden="true">
                <Icon name={s.icon} size={18} />
              </span>
              <span className="step-num" aria-hidden="true">
                {i + 1}
              </span>
              <p>
                <strong>{s.title}</strong> {s.text}
              </p>
            </li>
          ))}
        </ol>
      </section>

      <div className="grid-2">
        <section aria-labelledby="sellers-title">
          <div className="section-head">
            <h2 id="sellers-title">Sellers</h2>
            {sellers && <span className="count-pill">{sellers.length}</span>}
          </div>
          {error && <Notice kind="error">{error}</Notice>}
          {!sellers && !error && (
            <div className="seller-list">
              <LoadingLabel>Loading sellers</LoadingLabel>
              {[0, 1, 2].map((i) => (
                <div className="card seller-card" key={i} aria-hidden="true">
                  <Skeleton w={44} h={44} r="50%" />
                  <div className="seller-main skeleton-stack">
                    <Skeleton w="45%" h={16} />
                    <Skeleton w="70%" />
                    <Skeleton w="50%" h={30} r={8} />
                  </div>
                </div>
              ))}
            </div>
          )}
          {sellers && sellers.length === 0 && (
            <Empty
              icon="user"
              action={
                <a className="btn btn-secondary btn-sm" href="#become-a-seller">
                  <span>Add a seller</span>
                </a>
              }
            >
              No sellers yet. Add the first one.
            </Empty>
          )}
          <div className="seller-list stagger">
            {sellers?.map((s, i) => (
              <article className="card card-hover seller-card" key={s.id} style={{ ['--i' as string]: Math.min(i, 10) }}>
                <Avatar name={s.name} />
                <div className="seller-main">
                  <div className="seller-title">
                    <h3>{s.name}</h3>
                    <Badge status={s.onboardingStatus} />
                  </div>
                  <p className="muted">{s.headline || 'No headline yet'}</p>
                  <div className="row-gap">
                    <Link className="btn btn-soft btn-sm" href={`/s/${s.slug}`}>
                      <span>Pay {s.name.split(' ')[0]}</span>
                    </Link>
                    <Link className="btn btn-secondary btn-sm" href={`/sellers/${s.id}`}>
                      <span>Seller dashboard</span>
                    </Link>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
        <section aria-labelledby="become-a-seller" className="sticky-col">
          <div className="section-head">
            <h2 id="become-a-seller">Become a seller</h2>
          </div>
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
          aria-describedby="headline-help"
        />
        <span id="headline-help" className="help">
          {headline.length}/140. Shown on your public page.
        </span>
      </label>
      {error && <Notice kind="error">{error}</Notice>}
      <Button loading={busy} block>
        {busy ? 'Creating account...' : 'Create seller account'}
      </Button>
      <p className="help">
        Creates a connected account (Accounts v2, recipient configuration) and takes you to the seller dashboard to
        start onboarding.
      </p>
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
