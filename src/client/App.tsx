import { useState } from 'react';
import { api, type AppConfig } from './api';
import { DemoPanel } from './DemoPanel';
import { useData } from './hooks';
import { Admin } from './pages/Admin';
import { DemoCheckout } from './pages/DemoCheckout';
import { DemoOnboarding } from './pages/DemoOnboarding';
import { Home } from './pages/Home';
import { PayReturn } from './pages/PayReturn';
import { SellerDashboard } from './pages/SellerDashboard';
import { SellerPage } from './pages/SellerPage';
import { Link, match, useLocation } from './router';

export function App() {
  const { path, query } = useLocation();
  const { data: config } = useData(() => api<AppConfig>('/api/config'));
  const [panelOpen, setPanelOpen] = useState(false);

  // The fake hosted pages stand in for Stripe, so they get no app chrome.
  let m: Record<string, string> | null;
  if ((m = match('/demo/checkout/:id', path))) return <DemoCheckout sessionId={m.id!} />;
  if ((m = match('/demo/onboarding/:id', path))) return <DemoOnboarding accountId={m.id!} query={query} />;

  let page;
  if (path === '/') page = <Home />;
  else if (path === '/admin') page = <Admin />;
  else if (path === '/pay/return') page = <PayReturn sessionId={query.get('session_id')} />;
  else if ((m = match('/s/:slug', path))) page = <SellerPage slug={m.slug!} canceled={query.has('canceled')} />;
  else if ((m = match('/sellers/:id', path)))
    page = <SellerDashboard id={m.id!} returned={query.get('onboarding') === 'returned'} />;
  else
    page = (
      <div className="card">
        <h1>Not found</h1>
        <p>
          <Link href="/">Back to the marketplace</Link>
        </p>
      </div>
    );

  return (
    <>
      {config?.mode === 'demo' && (
        <div className="mode-banner mode-demo">
          <span>
            <strong>Demo mode.</strong> A built-in fake Stripe handles every call. No keys, no real money.
          </span>
          <button className="btn btn-small btn-light" onClick={() => setPanelOpen(true)}>
            Simulate webhook events
          </button>
        </div>
      )}
      {config?.mode === 'test' && (
        <div className="mode-banner mode-test">
          <span>
            <strong>Stripe test mode.</strong> Use test cards like 4242 4242 4242 4242.
          </span>
        </div>
      )}
      {config?.mode === 'live' && (
        <div className="mode-banner mode-live">
          <strong>Live mode. Real money moves.</strong>
        </div>
      )}
      <header className="topbar">
        <div className="container topbar-inner">
          <Link href="/" className="brand">
            <span className="brand-mark" aria-hidden="true" />
            Connect Starter
          </Link>
          <nav aria-label="Main">
            <Link href="/" className={path === '/' ? 'active' : ''}>
              Marketplace
            </Link>
            <Link href="/admin" className={path === '/admin' ? 'active' : ''}>
              Platform admin
            </Link>
          </nav>
        </div>
      </header>
      <main className="container">{page}</main>
      <footer className="container footer">
        Destination charges with an application fee, a webhook inbox and a double-entry ledger.
      </footer>
      {config?.mode === 'demo' && panelOpen && <DemoPanel onClose={() => setPanelOpen(false)} />}
    </>
  );
}
