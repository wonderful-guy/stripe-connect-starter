import type { ReactNode } from 'react';
import { statusLabel } from './format';
import { Icon, type IconName } from './ui';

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
  return (
    <span className={`badge badge-${tone[status] ?? 'gray'}`}>
      <span className="badge-dot" aria-hidden="true" />
      {children ?? statusLabel[status] ?? status}
    </span>
  );
}

export function Stat({
  label,
  value,
  hint,
  icon,
  accent,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: IconName;
  accent?: boolean;
}) {
  return (
    <div className={`stat ${accent ? 'stat-accent' : ''}`}>
      <div className="stat-label">
        {icon && <Icon name={icon} size={14} />}
        {label}
      </div>
      <div className="stat-value">{value}</div>
      {hint ? <div className="stat-hint">{hint}</div> : null}
    </div>
  );
}

const noticeIcon: Record<string, IconName> = {
  info: 'info',
  warn: 'alert',
  error: 'alert',
  success: 'checkCircle',
};

export function Notice({
  kind = 'info',
  children,
}: {
  kind?: 'info' | 'warn' | 'error' | 'success';
  children: ReactNode;
}) {
  return (
    <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon name={noticeIcon[kind]!} size={18} />
      <div>{children}</div>
    </div>
  );
}

export function Empty({
  children,
  icon = 'inbox',
  action,
}: {
  children: ReactNode;
  icon?: IconName;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-art" aria-hidden="true">
        <Icon name={icon} size={26} />
      </div>
      <p>{children}</p>
      {action}
    </div>
  );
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

/** Inline form error with an icon. */
export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <span id={id} className="field-error" role="alert">
      <Icon name="alert" size={14} />
      {children}
    </span>
  );
}
