import { useState } from 'react';
import { api } from '../api';
import { Notice } from '../components';
import { useData } from '../hooks';
import { Button, Skeleton } from '../ui';

interface FakeAccount {
  id: string;
  displayName: string;
  email: string;
  transfers: string;
  requirements: string[];
}

/** Stands in for Stripe's hosted Connect onboarding in demo mode. */
export function DemoOnboarding({ accountId, query }: { accountId: string; query: URLSearchParams }) {
  const { data: a, error } = useData(
    () => api<FakeAccount>(`/api/demo/accounts/${encodeURIComponent(accountId)}`),
    [accountId],
  );
  const [busy, setBusy] = useState(false);
  const returnUrl = query.get('return_url') ?? '/';

  const submit = async () => {
    setBusy(true);
    await api(`/api/demo/accounts/${accountId}/complete`, {});
    window.location.href = returnUrl;
  };

  return (
    <div className="hosted">
      <div className="hosted-bar">
        <span className="hosted-tag">
          <span className="mode-dot" aria-hidden="true" />
          Fake Stripe onboarding (demo mode)
        </span>
      </div>
      <div className="hosted-narrow">
        {error && <Notice kind="error">{error}</Notice>}
        {!a && !error && (
          <div className="card hosted-onboarding" aria-hidden="true">
            <Skeleton w="70%" h={26} />
            <Skeleton w="50%" />
            <Skeleton h={120} r={12} />
            <Skeleton w="40%" h={40} r={8} />
          </div>
        )}
        {a && (
          <div className="card hosted-onboarding page">
            <h1>Get paid with Connect Starter</h1>
            <p className="muted">
              {a.displayName} · {a.email}
            </p>
            {a.requirements.length > 0 ? (
              <>
                <p>Stripe would collect these on its hosted form:</p>
                <ul className="checklist stagger">
                  {a.requirements.map((r, i) => (
                    <li key={r} style={{ ['--i' as string]: Math.min(i, 10) }}>
                      <span className="checklist-dot" aria-hidden="true" />
                      <span>{r}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <Notice kind="success">Nothing is due. This account can receive transfers.</Notice>
            )}
            <div className="row-gap">
              <Button onClick={submit} loading={busy}>
                {busy ? 'Submitting...' : 'Submit and finish'}
              </Button>
              <a className="btn btn-secondary" href={returnUrl}>
                <span>Save for later</span>
              </a>
            </div>
            <p className="help">
              Submitting sends an <code className="mono">account.updated</code> webhook. Save for later returns without
              it, so you can see that returning from onboarding does not mean it is done.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
