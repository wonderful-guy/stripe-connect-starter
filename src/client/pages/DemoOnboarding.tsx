import { useState } from 'react';
import { api } from '../api';
import { Notice } from '../components';
import { useData } from '../hooks';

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
      <div className="hosted-tag">Fake Stripe onboarding (demo mode)</div>
      {error && <Notice kind="error">{error}</Notice>}
      {a && (
        <div className="card hosted-onboarding">
          <h1>Get paid with Connect Starter</h1>
          <p className="muted">
            {a.displayName} · {a.email}
          </p>
          {a.requirements.length > 0 ? (
            <>
              <p>Stripe would collect these on its hosted form:</p>
              <ul className="checklist">
                {a.requirements.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </>
          ) : (
            <Notice kind="success">Nothing is due. This account can receive transfers.</Notice>
          )}
          <div className="row-gap">
            <button className="btn" onClick={submit} disabled={busy}>
              {busy ? 'Submitting...' : 'Submit and finish'}
            </button>
            <a className="btn btn-ghost" href={returnUrl}>
              Save for later
            </a>
          </div>
          <p className="muted tiny">
            Submitting sends an <code className="mono">account.updated</code> webhook. Save for later returns without
            it, so you can see that returning from onboarding does not mean it is done.
          </p>
        </div>
      )}
    </div>
  );
}
