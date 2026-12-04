/**
 * The port between the app and Stripe. The real Stripe SDK and the built-in
 * fake both implement it, so routes, webhook handlers and the ledger do not
 * know which one they are talking to.
 *
 * Webhook payloads keep Stripe's JSON shape in both modes. Handlers read them
 * through the small typed readers in webhooks/handlers.ts.
 */

export type CapabilityStatus = 'active' | 'pending' | 'restricted' | 'rejected' | 'unsupported';

export interface AccountStatus {
  accountId: string;
  /** Status of the recipient configuration's stripe_balance.stripe_transfers capability. */
  transfers: CapabilityStatus;
  /** Requirements the seller still has to provide (currently due or past due). */
  requirementsDue: string[];
}

export interface CreateAccountInput {
  sellerId: string;
  email: string;
  displayName: string;
  country: string;
  currency: string;
}

export interface CreateCheckoutInput {
  paymentId: string;
  sellerId: string;
  destinationAccountId: string;
  sellerName: string;
  amount: number;
  tip: number;
  applicationFee: number;
  currency: string;
  successUrl: string;
  cancelUrl: string;
}

export interface PaymentDetails {
  paymentIntentId: string;
  status: 'succeeded' | 'processing' | 'requires_action' | 'requires_payment_method' | 'canceled' | 'other';
  amount: number;
  currency: string;
  metadata: Record<string, string>;
  chargeId: string | null;
  /** Stripe's processing fee on the charge, from its balance transaction. */
  stripeFee: number | null;
  transferId: string | null;
  transferAmount: number | null;
  destination: string | null;
  applicationFeeId: string | null;
  applicationFeeAmount: number | null;
  /** Cumulative application fee refunded to the seller so far. */
  applicationFeeRefunded: number;
  amountRefunded: number;
  created: number;
}

export interface RefundDetails {
  id: string;
  paymentIntentId: string;
  amount: number;
  status: 'pending' | 'succeeded' | 'failed' | 'canceled' | 'requires_action';
  transferReversalAmount: number | null;
  created: number;
}

export interface Balance {
  available: number;
  pending: number;
}

export interface ProviderEvent {
  id: string;
  type: string;
  /** Unix seconds, as sent by Stripe. */
  created: number;
  /** Connected account id for Connect events, null for platform events. */
  account: string | null;
  object: Record<string, unknown>;
}

export class WebhookSignatureError extends Error {
  override name = 'WebhookSignatureError';
}

export interface PaymentsProvider {
  readonly kind: 'fake' | 'stripe';

  createConnectedAccount(input: CreateAccountInput, idempotencyKey: string): Promise<{ accountId: string }>;
  createOnboardingLink(accountId: string, urls: { refreshUrl: string; returnUrl: string }): Promise<{ url: string }>;
  getAccountStatus(accountId: string): Promise<AccountStatus>;

  createCheckoutSession(input: CreateCheckoutInput, idempotencyKey: string): Promise<{ id: string; url: string }>;
  getPaymentDetails(paymentIntentId: string): Promise<PaymentDetails>;

  createRefund(
    input: { paymentIntentId: string; amount: number; paymentId: string },
    idempotencyKey: string,
  ): Promise<{ id: string; status: RefundDetails['status'] }>;
  listRefunds(paymentIntentId: string): Promise<RefundDetails[]>;

  /** Balance of the platform, or of a connected account when accountId is given, in the app currency. */
  getBalance(accountId: string | null, currency: string): Promise<Balance>;

  /** Verifies the Stripe-Signature header over the raw body. Throws WebhookSignatureError. */
  verifyWebhook(rawBody: Buffer, signatureHeader: string | undefined): ProviderEvent;
}
