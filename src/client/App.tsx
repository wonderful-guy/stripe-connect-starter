import { useState } from 'react';
import { api, type AppConfig } from './api';
import { Empty } from './components';
import { DemoPanel } from './DemoPanel';
import { useData, useSlider } from './hooks';
import { Admin } from './pages/Admin';
import { DemoCheckout } from './pages/DemoCheckout';
import { DemoOnboarding } from './pages/DemoOnboarding';
import { Home } from './pages/Home';
import { PayReturn } from './pages/PayReturn';
import { SellerDashboard } from './pages/SellerDashboard';
import { SellerPage } from './pages/SellerPage';
import { Link, match, useLocation } from './router';
import { Button, Icon, Logo, ToastProvider } from './ui';

export function App() {
  const { path, query } = useLocation();
  const { data: config } = useData(() => api<AppConfig>('/api/config'));
  const [panelOpen, setPanelOpen] = useState(false);
  const nav = useSlider<HTMLElement>(path);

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
      <div className="narrow">
        <h1 className="sr-only">Not found</h1>
        <Empty
          icon="info"
          action={
            <Link className="btn btn-secondary" href="/">
              <span>Back to the marketplace</span>
            </Link>
          }
        >
          Not found. This page does not exist.
        </Empty>
      </div>
    );

  return (
    <ToastProvider>
      {config?.mode === 'demo' && (
        <div className="mode-banner mode-demo">
          <span className="mode-dot" aria-hidden="true" />
          <span>
            <strong>Demo mode.</strong> A built-in fake Stripe handles every call. No keys, no real money.
          </span>
        </div>
      )}
      {config?.mode === 'test' && (
        <div className="mode-banner mode-test">
          <span className="mode-dot" aria-hidden="true" />
          <span>
            <strong>Stripe test mode.</strong> Use test cards like 4242 4242 4242 4242.
          </span>
        </div>
      )}
      {config?.mode === 'live' && (
        <div className="mode-banner mode-live">
          <Icon name="alert" />
          <strong>Live mode. Real money moves.</strong>
        </div>
      )}
      <header className="topbar">
        <div className="container topbar-inner">
          <Link href="/" className="brand">
            <Logo />
            Connect Starter
          </Link>
          <nav aria-label="Main" className="nav-pill" ref={nav.ref}>
            <span className="slider" style={nav.style} aria-hidden="true" />
            <Link href="/" data-active={path === '/'} aria-current={path === '/' ? 'page' : undefined}>
              Marketplace
            </Link>
            <Link href="/admin" data-active={path === '/admin'} aria-current={path === '/admin' ? 'page' : undefined}>
              Platform admin
            </Link>
          </nav>
          <div className="topbar-actions">
            {config?.mode === 'demo' && (
              <Button variant="secondary" size="sm" icon="bolt" onClick={() => setPanelOpen(true)}>
                Simulate<span className="sm-sr-only"> webhook events</span>
              </Button>
            )}
          </div>
        </div>
      </header>
      <main className="container">
        <div className="page" key={path}>
          {page}
        </div>
      </main>
      <footer className="container footer">
        Destination charges with an application fee, a webhook inbox and a double-entry ledger.
      </footer>
      {config?.mode === 'demo' && panelOpen && <DemoPanel onClose={() => setPanelOpen(false)} />}
    </ToastProvider>
  );
}
