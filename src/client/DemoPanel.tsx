import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type DemoEvent } from './api';
import { Badge, Empty } from './components';
import { notifyDataChanged, useData, useFresh } from './hooks';
import { Button, Icon, Skeleton, type IconName } from './ui';

const SIMULATIONS: Array<{ kind: string; label: string; detail: string; icon: IconName; tone: string }> = [
  {
    kind: 'payment-succeeded',
    label: 'Payment succeeded',
    detail: 'Pays the newest open checkout, or a new one.',
    icon: 'card',
    tone: 'pos',
  },
  {
    kind: 'dispute-created',
    label: 'Dispute created',
    detail: 'Buyer disputes the newest paid payment.',
    icon: 'alert',
    tone: 'neg',
  },
  {
    kind: 'dispute-won',
    label: 'Dispute won',
    detail: 'Closes the open dispute in your favor.',
    icon: 'shield',
    tone: 'pos',
  },
  {
    kind: 'dispute-lost',
    label: 'Dispute lost',
    detail: 'Closes the open dispute against you.',
    icon: 'scale',
    tone: 'neg',
  },
  {
    kind: 'payout-paid',
    label: 'Payout paid',
    detail: 'Pays out the seller with the largest balance.',
    icon: 'bank',
    tone: 'accent',
  },
  {
    kind: 'requirements-due',
    label: 'Requirements due',
    detail: 'Stripe asks an active seller for more info.',
    icon: 'user',
    tone: 'warn',
  },
  {
    kind: 'duplicate',
    label: 'Resend last event',
    detail: 'Same event id again. The inbox drops it.',
    icon: 'retry',
    tone: 'muted',
  },
];

export function DemoPanel({ onClose }: { onClose: () => void }) {
  const { data: events, reload } = useData(() => api<DemoEvent[]>('/api/demo/events'));
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [closing, setClosing] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const fresh = useFresh(events ? events.map((e) => e.id) : null);

  // Let the slide-out finish before the panel unmounts.
  const close = useCallback(() => {
    setClosing(true);
    window.setTimeout(onClose, 200);
  }, [onClose]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const run = async (path: string, key: string) => {
    setBusy(key);
    try {
      const r = await api<{ message?: string }>(path, {});
      const text = r.message ?? 'Done.';
      setMessage({ ok: true, text });
    } catch (e) {
      const text = (e as Error).message;
      setMessage({ ok: false, text });
    } finally {
      setBusy(null);
      reload();
      notifyDataChanged();
    }
  };

  return (
    <div className={`drawer-backdrop ${closing ? 'closing' : ''}`} onClick={close}>
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Simulate events"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head">
          <div>
            <h2>Simulate webhook events</h2>
            <p className="muted small">
              Each button changes state inside the fake Stripe, which then sends signed events to{' '}
              <code className="mono">/webhooks/stripe</code>, exactly like Stripe does.
            </p>
          </div>
          <button ref={closeRef} className="icon-btn icon-btn-lg" onClick={close} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="sim-grid">
          {SIMULATIONS.map((s) => (
            <button
              key={s.kind}
              className={`sim ${busy === s.kind ? 'working' : ''}`}
              disabled={busy !== null}
              aria-busy={busy === s.kind || undefined}
              onClick={() => run(`/api/demo/simulate/${s.kind}`, s.kind)}
            >
              <span className={`sim-icon tone-${s.tone}`} aria-hidden="true">
                {busy === s.kind ? <span className="btn-spinner" /> : <Icon name={s.icon} size={18} />}
              </span>
              <span className="sim-text">
                <span className="sim-label">{s.label}</span>
                <span className="sim-detail">{s.detail}</span>
              </span>
            </button>
          ))}
        </div>

        <div className="sim-result" aria-live="polite">
          {message && (
            <div key={message.text} className={`notice ${message.ok ? 'notice-success' : 'notice-error'}`}>
              <Icon name={message.ok ? 'checkCircle' : 'alert'} size={18} />
              <div>{message.text}</div>
            </div>
          )}
        </div>

        <div className="section-head">
          <h3>Recent events</h3>
          {events && <span className="count-pill">{events.length}</span>}
        </div>
        {!events ? (
          <div className="card flush" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div className="skeleton-row" key={i}>
                <Skeleton w="60%" />
                <Skeleton w="30%" />
              </div>
            ))}
          </div>
        ) : events.length === 0 ? (
          <Empty icon="webhook">No events yet. Fire one with a button above.</Empty>
        ) : (
          <div className="card flush">
            <div className="table-wrap">
              <table className="table compact">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Sent</th>
                    <th>Inbox</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.id} className={fresh.has(e.id) ? 'row-new' : ''}>
                      <td>
                        <div className="mono small">{e.type}</div>
                        <div className="muted tiny mono">{e.id}</div>
                      </td>
                      <td>
                        <Badge status={e.delivery.status} />
                        {e.delivery.attempts > 1 && <span className="muted tiny"> x{e.delivery.attempts}</span>}
                      </td>
                      <td>{e.inbox ? <Badge status={e.inbox.status} /> : <span className="muted">-</span>}</td>
                      <td className="num">
                        <Button
                          variant="ghost"
                          size="sm"
                          icon="retry"
                          loading={busy === e.id}
                          disabled={busy !== null}
                          onClick={() => run(`/api/demo/events/${e.id}/resend`, e.id)}
                        >
                          Resend
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
