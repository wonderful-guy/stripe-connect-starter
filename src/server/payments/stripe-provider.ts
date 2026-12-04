import type Stripe from 'stripe';
import {
  WebhookSignatureError,
  type AccountStatus,
  type Balance,
  type CapabilityStatus,
  type CreateAccountInput,
  type CreateCheckoutInput,
  type PaymentDetails,
  type PaymentsProvider,
  type ProviderEvent,
  type RefundDetails,
} from './provider';

type StripeClient = InstanceType<typeof Stripe>;

const idOf = (v: string | { id: string } | null | undefined): string | null =>
  v == null ? null : typeof v === 'string' ? v : v.id;

/** Real Stripe, through the official SDK. Used when STRIPE_SECRET_KEY is set. */
export class StripeProvider implements PaymentsProvider {
  readonly kind = 'stripe' as const;

  private constructor(private readonly stripe: StripeClient, private readonly webhookSecrets: string[]) {}

  static async create(secretKey: string, webhookSecrets: string[]): Promise<StripeProvider> {
    // Loaded lazily so demo mode never touches the SDK.
    const { default: StripeCtor } = await import('stripe');
    const stripe = new StripeCtor(secretKey, {
      maxNetworkRetries: 2,
      appInfo: { name: 'stripe-connect-starter', url: 'https://github.com/wonderful-guy/stripe-connect-starter' },
    });
    return new StripeProvider(stripe, webhookSecrets);
  }

  /**
   * Accounts v2 with the recipient configuration: the platform is the merchant of
   * record, pays Stripe fees and carries negative balance liability. That is the
   * setup Stripe documents for marketplaces using destination charges.
   */
  async createConnectedAccount(input: CreateAccountInput, idempotencyKey: string): Promise<{ accountId: string }> {
    const account = await this.stripe.v2.core.accounts.create(
      {
        contact_email: input.email,
        display_name: input.displayName,
        dashboard: 'express',
        identity: { country: input.country },
        defaults: {
          currency: input.currency,
          responsibilities: { fees_collector: 'application', losses_collector: 'application' },
        },
        configuration: {
          recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
        },
        metadata: { seller_id: input.sellerId },
        include: ['configuration.recipient', 'requirements'],
      },
      { idempotencyKey },
    );
    return { accountId: account.id };
  }

  async createOnboardingLink(
    accountId: string,
    urls: { refreshUrl: string; returnUrl: string },
  ): Promise<{ url: string }> {
    const link = await this.stripe.v2.core.accountLinks.create({
      account: accountId,
      use_case: {
        type: 'account_onboarding',
        account_onboarding: { refresh_url: urls.refreshUrl, return_url: urls.returnUrl },
      },
    });
    return { url: link.url };
  }

  async getAccountStatus(accountId: string): Promise<AccountStatus> {
    const account = await this.stripe.v2.core.accounts.retrieve(accountId, {
      include: ['configuration.recipient', 'requirements'],
    });
    const transfers = account.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status;
    const due = (account.requirements?.entries ?? [])
      .filter((e) => e.minimum_deadline?.status === 'currently_due' || e.minimum_deadline?.status === 'past_due')
      .map((e) => e.description);
    return { accountId, transfers: (transfers ?? 'restricted') as CapabilityStatus, requirementsDue: due };
  }

  /**
   * Destination charge through Checkout. The buyer pays the platform, the full
   * amount is transferred to the seller, and application_fee_amount comes back
   * to the platform. payment_method_types is left out on purpose so the
   * Dashboard controls which payment methods show up.
   */
  async createCheckoutSession(
    input: CreateCheckoutInput,
    idempotencyKey: string,
  ): Promise<{ id: string; url: string }> {
    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [
      {
        quantity: 1,
        price_data: {
          currency: input.currency,
          unit_amount: input.amount,
          product_data: { name: `Payment to ${input.sellerName}` },
        },
      },
    ];
    if (input.tip > 0) {
      lineItems.push({
        quantity: 1,
        price_data: { currency: input.currency, unit_amount: input.tip, product_data: { name: 'Tip' } },
      });
    }
    const metadata = { payment_id: input.paymentId, seller_id: input.sellerId };
    const session = await this.stripe.checkout.sessions.create(
      {
        mode: 'payment',
        line_items: lineItems,
        client_reference_id: input.paymentId,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        metadata,
        payment_intent_data: {
          application_fee_amount: input.applicationFee,
          transfer_data: { destination: input.destinationAccountId },
          metadata,
        },
      },
      { idempotencyKey },
    );
    if (!session.url) throw new Error('Checkout Session has no URL');
    return { id: session.id, url: session.url };
  }

  async getPaymentDetails(paymentIntentId: string): Promise<PaymentDetails> {
    const pi = await this.stripe.paymentIntents.retrieve(paymentIntentId, {
      expand: ['latest_charge.balance_transaction', 'latest_charge.transfer', 'latest_charge.application_fee'],
    });
    const charge = typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
    const bt = charge && typeof charge.balance_transaction === 'object' ? charge.balance_transaction : null;
    const transfer = charge && typeof charge.transfer === 'object' ? charge.transfer : null;
    const fee = charge && typeof charge.application_fee === 'object' ? charge.application_fee : null;
    const known = ['succeeded', 'processing', 'requires_action', 'requires_payment_method', 'canceled'] as const;
    const status = (known as readonly string[]).includes(pi.status) ? (pi.status as PaymentDetails['status']) : 'other';
    return {
      paymentIntentId: pi.id,
      status,
      amount: pi.amount,
      currency: pi.currency,
      metadata: { ...pi.metadata },
      chargeId: charge?.id ?? null,
      stripeFee: bt?.fee ?? null,
      transferId: transfer?.id ?? idOf(charge?.transfer),
      transferAmount: transfer?.amount ?? null,
      destination: transfer ? idOf(transfer.destination) : idOf(pi.transfer_data?.destination),
      applicationFeeId: fee?.id ?? idOf(charge?.application_fee),
      applicationFeeAmount: fee?.amount ?? charge?.application_fee_amount ?? null,
      applicationFeeRefunded: fee?.amount_refunded ?? 0,
      amountRefunded: charge?.amount_refunded ?? 0,
      created: pi.created,
    };
  }

  async createRefund(
    input: { paymentIntentId: string; amount: number; paymentId: string },
    idempotencyKey: string,
  ): Promise<{ id: string; status: RefundDetails['status'] }> {
    const refund = await this.stripe.refunds.create(
      {
        payment_intent: input.paymentIntentId,
        amount: input.amount,
        // Destination charge refunds: pull the money back from the seller and
        // give back the matching share of the platform fee.
        reverse_transfer: true,
        refund_application_fee: true,
        metadata: { payment_id: input.paymentId },
      },
      { idempotencyKey },
    );
    return { id: refund.id, status: normalizeRefundStatus(refund.status) };
  }

  async listRefunds(paymentIntentId: string): Promise<RefundDetails[]> {
    const out: RefundDetails[] = [];
    for await (const r of this.stripe.refunds.list({
      payment_intent: paymentIntentId,
      limit: 100,
      expand: ['data.transfer_reversal'],
    })) {
      const reversal = typeof r.transfer_reversal === 'object' ? r.transfer_reversal : null;
      out.push({
        id: r.id,
        paymentIntentId,
        amount: r.amount,
        status: normalizeRefundStatus(r.status),
        transferReversalAmount: reversal?.amount ?? null,
        created: r.created,
      });
    }
    return out.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  }

  async getBalance(accountId: string | null, currency: string): Promise<Balance> {
    const balance = accountId
      ? await this.stripe.balance.retrieve({}, { stripeAccount: accountId })
      : await this.stripe.balance.retrieve();
    const sum = (list: Array<{ amount: number; currency: string }>) =>
      list.filter((b) => b.currency === currency).reduce((s, b) => s + b.amount, 0);
    return { available: sum(balance.available), pending: sum(balance.pending) };
  }

  verifyWebhook(rawBody: Buffer, signatureHeader: string | undefined): ProviderEvent {
    if (!signatureHeader) throw new WebhookSignatureError('Missing Stripe-Signature header');
    let lastError: unknown;
    // The platform endpoint and the Connect endpoint have different secrets.
    for (const secret of this.webhookSecrets) {
      try {
        const event = this.stripe.webhooks.constructEvent(rawBody, signatureHeader, secret);
        return {
          id: event.id,
          type: event.type,
          created: event.created,
          account: event.account ?? null,
          object: event.data.object as unknown as Record<string, unknown>,
        };
      } catch (err) {
        lastError = err;
      }
    }
    throw new WebhookSignatureError(lastError instanceof Error ? lastError.message : 'Invalid signature');
  }
}

function normalizeRefundStatus(status: string | null): RefundDetails['status'] {
  switch (status) {
    case 'succeeded':
    case 'failed':
    case 'canceled':
    case 'requires_action':
      return status;
    default:
      return 'pending';
  }
}
