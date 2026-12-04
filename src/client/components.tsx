import type { ReactNode } from 'react';
import { statusLabel } from './format';

const tone: Record<string, string> = {
  active: 'green',
  succeeded: 'green',
  paid: 'green',
  won: 'green',
  processed: 'green',
  delivered: 'green',
  pending: 'amber',
  in_transit: 'amber',
  action_required: 'amber',
  partially_refunded: 'blue',
  refunded: 'gray',
  expired: 'gray',
  ignored: 'gray',
  needs_response: 'red',
  under_review: 'amber',
  lost: 'red',
  failed: 'red',
  rejected: 'red',
};

export function Badge({ status, children }: { status: string; children?: ReactNode }) {
  return <span className={`badge badge-${tone[status] ?? 'gray'}`}>{children ?? statusLabel[status] ?? status}</span>;
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint ? <div className="stat-hint">{hint}</div> : null}
    </div>
  );
}

export function Notice({
  kind = 'info',
  children,
}: {
  kind?: 'info' | 'warn' | 'error' | 'success';
  children: ReactNode;
}) {
  return (
    <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Mono({ children }: { children: ReactNode }) {
  return <code className="mono">{children}</code>;
}

export function DisputeBadge({ status }: { status: string | null }) {
  if (!status) return null;
  if (status === 'won') return <Badge status="won">Dispute won</Badge>;
  if (status === 'lost') return <Badge status="lost">Dispute lost</Badge>;
  return <Badge status="needs_response">Disputed</Badge>;
}
