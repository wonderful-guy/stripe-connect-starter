import { useEffect, useState } from 'react';
import { api, type DemoEvent } from './api';
import { Badge } from './components';
import { notifyDataChanged, useData } from './hooks';

const SIMULATIONS: Array<{ kind: string; label: string; detail: string }> = [
  { kind: 'payment-succeeded', label: 'Payment succeeded', detail: 'Pays the newest open checkout, or a new one.' },
  { kind: 'dispute-created', label: 'Dispute created', detail: 'Buyer disputes the newest paid payment.' },
  { kind: 'dispute-won', label: 'Dispute won', detail: 'Closes the open dispute in your favor.' },
  { kind: 'dispute-lost', label: 'Dispute lost', detail: 'Closes the open dispute against you.' },
  { kind: 'payout-paid', label: 'Payout paid', detail: 'Pays out the seller with the largest balance.' },
  { kind: 'requirements-due', label: 'Requirements due', detail: 'Stripe asks an active seller for more info.' },
  { kind: 'duplicate', label: 'Resend last event', detail: 'Same event id again. The inbox drops it.' },
];

export function DemoPanel({ onClose }: { onClose: () => void }) {
  const { data: events, reload } = useData(() => api<DemoEvent[]>('/api/demo/events'));
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = async (path: string, key: string) => {
    setBusy(key);
    try {
      const r = await api<{ message?: string }>(path, {});
      setMessage({ ok: true, text: r.message ?? 'Done.' });
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
      reload();
      notifyDataChanged();
    }
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Simulate events"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head">
          <h2>Simulate webhook events</h2>
          <button className="btn btn-small btn-ghost" onClick={onClose} aria-label="Close">
            Close
          </button>
        </div>
        <p className="muted">
          Each button changes state inside the fake Stripe, which then sends signed events to{' '}
          <code className="mono">/webhooks/stripe</code>, exactly like Stripe does.
        </p>
        <div className="sim-grid">
          {SIMULATIONS.map((s) => (
            <button
              key={s.kind}
              className="sim"
              disabled={busy !== null}
              onClick={() => run(`/api/demo/simulate/${s.kind}`, s.kind)}
            >
              <span className="sim-label">{busy === s.kind ? 'Working...' : s.label}</span>
              <span className="sim-detail">{s.detail}</span>
            </button>
          ))}
        </div>
        {message && <div className={`notice ${message.ok ? 'notice-success' : 'notice-error'}`}>{message.text}</div>}
        <h3>Recent events</h3>
        <div className="table-wrap">
          <table className="table compact">
            <thead>
              <tr>
                <th>Type</th>
                <th>Sent</th>
                <th>Inbox</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(events ?? []).map((e) => (
                <tr key={e.id}>
                  <td>
                    <div className="mono small">{e.type}</div>
                    <div className="muted tiny">{e.id}</div>
                  </td>
                  <td>
                    <Badge status={e.delivery.status} />
                    {e.delivery.attempts > 1 && <span className="muted tiny"> x{e.delivery.attempts}</span>}
                  </td>
                  <td>{e.inbox ? <Badge status={e.inbox.status} /> : <span className="muted">-</span>}</td>
                  <td>
                    <button
                      className="btn btn-small btn-ghost"
                      disabled={busy !== null}
                      onClick={() => run(`/api/demo/events/${e.id}/resend`, e.id)}
                    >
                      Resend
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </aside>
    </div>
  );
}
