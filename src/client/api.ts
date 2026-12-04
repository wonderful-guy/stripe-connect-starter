export type OnboardingStatus = 'action_required' | 'pending' | 'active' | 'rejected';

export interface AppConfig {
  mode: 'demo' | 'test' | 'live';
  currency: string;
  fee: { bps: number; fixed: number; onTips: boolean };
  publicUrl: string;
}

export interface Seller {
  id: string;
  slug: string;
  name: string;
  headline: string;
  stripeAccountId: string | null;
  onboardingStatus: OnboardingStatus;
  requirementsDue: number;
  createdAt: string;
}

export interface Refund {
  id: string;
  amount: number;
  status: string;
  transferReversal: number | null;
  applicationFeeRefund: number | null;
  createdAt: string;
}

export interface Payment {
  id: string;
  sellerId: string;
  checkoutSessionId: string | null;
  paymentIntentId: string | null;
  chargeId: string | null;
  amount: number;
  tip: number;
  total: number;
  applicationFee: number;
  stripeFee: number | null;
  currency: string;
  status: 'pending' | 'succeeded' | 'partially_refunded' | 'refunded' | 'expired' | 'failed';
  amountRefunded: number;
  disputed: boolean;
  disputeStatus: string | null;
  createdAt: string;
  refunds?: Refund[];
  sellerName?: string;
  sellerSlug?: string;
}

export interface Payout {
  id: string;
  amount: number;
  currency: string;
  status: string;
  arrivalDate: string | null;
  createdAt: string;
}

export interface SellerDashboard {
  seller: Seller & { email: string };
  ledgerBalance: number;
  stripeBalance: { available: number; pending: number } | null;
  balanceError: string | null;
  totals: { gross: number; tips: number; fees: number; refunded: number; paidOut: number };
  payments: Payment[];
  payouts: Payout[];
}

export interface Summary {
  currency: string;
  sellers: number;
  activeSellers: number;
  payments: number;
  grossVolume: number;
  tips: number;
  applicationFees: number;
  stripeFees: number;
  refunded: number;
  openDisputes: number;
  disputedAmount: number;
  lostDisputes: number;
  platformBalance: number;
  sellerBalances: number;
  paidOut: number;
  trialBalance: number;
}

export interface LedgerView {
  labels: Record<string, string>;
  balances: Array<{ account: string; balance: number }>;
  trialBalance: number;
  transactions: Array<{
    id: number;
    idempotencyKey: string;
    refType: string;
    refId: string;
    description: string;
    currency: string;
    occurredAt: string;
    entries: Array<{ account: string; amount: number }>;
  }>;
}

export interface Reconciliation {
  currency: string;
  matched: boolean;
  rows: Array<{
    label: string;
    account: string;
    ledger: number;
    stripe: number | null;
    difference: number | null;
    error?: string;
  }>;
}

export interface Dispute {
  id: string;
  paymentId: string;
  amount: number;
  reason: string;
  status: string;
  sellerName: string;
  currency: string;
  createdAt: string;
}

export interface InboxRow {
  id: string;
  type: string;
  account: string | null;
  status: string;
  attempts: number;
  last_error: string | null;
  received_at: string;
}

export interface DemoEvent {
  id: string;
  type: string;
  created: number;
  account: string | null;
  delivery: { status: string; attempts: number; lastStatus: number | null };
  inbox: { status: string; attempts: number } | null;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as { message?: string } | null;
  if (!res.ok) throw new ApiError(data?.message ?? `Request failed (${res.status})`, res.status);
  return data as T;
}
