import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import { money } from './format';
import { useAnimatedNumber, type SortDir } from './hooks';

/* Icons: 24px grid, 1.5px stroke, round caps. */
const PATHS = {
  arrowRight: 'M5 12h14M13 6l6 6-6 6',
  arrowLeft: 'M19 12H5M11 6l-6 6 6 6',
  bolt: 'M13 3 5 13.5h6L10 21l9-11h-6.5L13 3Z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  close: 'M6 6l12 12M18 6 6 18',
  alert: 'M12 8.5v4.5M12 16.5h.01M10.3 4.2 2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z',
  info: 'M12 11v5.5M12 7.5h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  checkCircle: 'M8.5 12.5l2.5 2.5 4.5-5.5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  lock: 'M7.5 10.5V8a4.5 4.5 0 0 1 9 0v2.5M6.5 10.5h11a1.5 1.5 0 0 1 1.5 1.5v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a1.5 1.5 0 0 1 1.5-1.5Z',
  user: 'M16 7.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4.5 20a7.5 7.5 0 0 1 15 0',
  card: 'M3 9.5h18M6.5 15h3.5M5 5.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z',
  webhook: 'M12 3v6M12 9l-4.5 7.5M12 9l4.5 7.5M5 19h14M7.5 16.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM21.5 16.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  refund: 'M4 9h11a5 5 0 0 1 0 10h-4M4 9l4-4M4 9l4 4',
  retry: 'M4 12a8 8 0 0 1 13.7-5.7L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.7L4 15.5M4 20v-4.5h4.5',
  external: 'M14 5h5v5M19 5l-8 8M10 6H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-3',
  sort: 'M8 9.5 12 5.5l4 4M8 14.5l4 4 4-4',
  sortUp: 'M7 14.5l5-5 5 5',
  sortDown: 'M7 9.5l5 5 5-5',
  inbox: 'M3.5 13.5h4.5l1.5 2.5h5l1.5-2.5h4.5M5.5 5.5h13l2 8V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-3.5l2-8Z',
  scale: 'M12 4v16M7 20h10M5 7.5h14M5 7.5 2.5 14a3 3 0 0 0 5 0L5 7.5ZM19 7.5 16.5 14a3 3 0 0 0 5 0L19 7.5Z',
  shield: 'M12 3.5 5 6v5.5c0 4.2 2.8 7.6 7 9 4.2-1.4 7-4.8 7-9V6l-7-2.5ZM9 12l2.2 2.2L15 10',
  bank: 'M4 9.5 12 4l8 5.5M5.5 10v7M10 10v7M14 10v7M18.5 10v7M3.5 19.5h17',
  clock: 'M12 7.5V12l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  wallet: 'M17 12.5h.01M4 7.5V17a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2H5.5A1.5 1.5 0 0 1 4 6.5v0A1.5 1.5 0 0 1 5.5 5H17',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={`icon ${className ?? ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="9" fill="var(--accent)" />
      <path d="M11 20.5c0-6 10-3 10-9" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="11" cy="21" r="3" fill="#fff" />
      <circle cx="21" cy="11" r="3" fill="#fff" />
    </svg>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'dark';
  size?: 'sm' | 'md' | 'lg';
  block?: boolean;
  loading?: boolean;
  icon?: IconName;
};

/** Keeps its label while loading and shows a small spinner next to it. */
export function Button({
  variant = 'primary',
  size = 'md',
  block,
  loading,
  icon,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  const cls = ['btn', `btn-${variant}`, size !== 'md' && `btn-${size}`, block && 'btn-block', className]
    .filter(Boolean)
    .join(' ');
  return (
    <button className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading ? <span className="btn-spinner" aria-hidden="true" /> : icon ? <Icon name={icon} /> : null}
      <span>{children}</span>
    </button>
  );
}

export function Skeleton({ w, h = 14, r }: { w?: number | string; h?: number | string; r?: number | string }) {
  return <span className="skeleton" style={{ width: w ?? '100%', height: h, borderRadius: r }} aria-hidden="true" />;
}

export function SkeletonTable({ rows = 5, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="card flush" aria-hidden="true">
      <div className="skeleton-head" />
      {Array.from({ length: rows }, (_, r) => (
        <div className="skeleton-row" key={r}>
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton key={c} w={`${c === 0 ? 70 : 40 + ((r + c) % 3) * 15}%`} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function SkeletonStats({ count = 5 }: { count?: number }) {
  return (
    <div className="stats" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div className="stat" key={i}>
          <Skeleton w="55%" h={10} />
          <Skeleton w="75%" h={26} r={8} />
          <Skeleton w="45%" h={10} />
        </div>
      ))}
    </div>
  );
}

/** Screen reader text for a page that is still loading. */
export function LoadingLabel({ children = 'Loading' }: { children?: ReactNode }) {
  return (
    <span className="sr-only" role="status">
      {children}
    </span>
  );
}

/** Money that tweens when the amount changes. */
export function Money({
  value,
  currency = 'usd',
  countUp,
}: {
  value: number;
  currency?: string;
  countUp?: boolean;
}) {
  const shown = useAnimatedNumber(value, countUp ? { from: 0 } : {});
  return <>{money(Math.round(shown), currency)}</>;
}

export function Count({ value }: { value: number }) {
  const shown = useAnimatedNumber(value, { from: 0 });
  return <>{Math.round(shown)}</>;
}

const AVATAR_TONES = 6;

export function Avatar({ name, size }: { name: string; size?: 'lg' }) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  return (
    <div className={`avatar avatar-${hash % AVATAR_TONES} ${size === 'lg' ? 'avatar-lg' : ''}`} aria-hidden="true">
      {letters}
    </div>
  );
}

/* Sortable table header cell. */
export function SortTh<K extends string>({
  id,
  sort,
  onSort,
  num,
  children,
}: {
  id: K;
  sort: { key: K; dir: SortDir };
  onSort: (key: K) => void;
  num?: boolean;
  children: ReactNode;
}) {
  const active = sort.key === id;
  return (
    <th className={num ? 'num' : undefined} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className={`th-sort ${active ? 'on' : ''}`} onClick={() => onSort(id)}>
        {children}
        <Icon name={active ? (sort.dir === 'asc' ? 'sortUp' : 'sortDown') : 'sort'} size={14} />
      </button>
    </th>
  );
}

/* Toasts */
type ToastKind = 'success' | 'error' | 'info';
interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
  leaving?: boolean;
}

const ToastContext = createContext<(kind: ToastKind, text: string) => void>(() => {});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    window.setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), 220);
  }, []);

  const push = useCallback(
    (kind: ToastKind, text: string) => {
      const id = nextId.current++;
      setToasts((list) => [...list.slice(-3), { id, kind, text }]);
      window.setTimeout(() => dismiss(id), kind === 'error' ? 7000 : 4500);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind} ${t.leaving ? 'leaving' : ''}`}>
            <Icon name={t.kind === 'success' ? 'checkCircle' : t.kind === 'error' ? 'alert' : 'info'} size={18} />
            <span className="toast-text">{t.text}</span>
            <button type="button" className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Dismiss">
              <Icon name="close" size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** Native modal dialog with a scale and fade entrance. */
export function Dialog({
  title,
  onClose,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-label={title}
      onClose={onClose}
      onCancel={onClose}
      onClick={(e) => {
        // A click on the backdrop lands on the dialog element itself.
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="dialog-body">
        <h2>{title}</h2>
        {children}
      </div>
      <div className="dialog-foot">{footer}</div>
    </dialog>
  );
}

/* Bar chart of recent payments. One bar per payment, oldest first. */
export interface BarDatum {
  id: string;
  value: number;
  label: string;
  detail: string;
  tone: 'accent' | 'pos' | 'warn' | 'neg' | 'muted';
}

export function Bars({ data, format }: { data: BarDatum[]; format: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const ticks = [1, 0.5, 0];
  return (
    <div className="bars" onMouseLeave={() => setHover(null)}>
      <div className="bars-grid" aria-hidden="true">
        {ticks.map((t) => (
          <div key={t} className="bars-tick">
            <span>{format(Math.round(max * t))}</span>
          </div>
        ))}
      </div>
      <ul className="bars-plot">
        {data.map((d, i) => (
          <li
            key={d.id}
            className={`bar bar-${d.tone} ${hover === i ? 'on' : ''} ${hover !== null && hover !== i ? 'dim' : ''}`}
            style={{ ['--h' as string]: `${Math.max(3, (d.value / max) * 100)}%`, ['--i' as string]: Math.min(i, 12) }}
            tabIndex={0}
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
            aria-label={`${d.label}: ${format(d.value)}, ${d.detail}`}
          >
            <span className="bar-fill" />
            {hover === i && (
              <span
                className="bars-tip"
                role="tooltip"
                data-edge={i < data.length * 0.25 ? 'start' : i >= data.length * 0.75 ? 'end' : undefined}
              >
                <strong>{format(d.value)}</strong>
                <span>{d.label}</span>
                <span className="bars-tip-detail">{d.detail}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
