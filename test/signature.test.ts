import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { WebhookSignatureError } from '../src/server/payments/provider';
import { signPayload, verifySignature } from '../src/server/payments/signature';

const secret = 'whsec_test_secret';
const payload = JSON.stringify({
  id: 'evt_1',
  object: 'event',
  type: 'payment_intent.succeeded',
  data: { object: {} },
});

describe('webhook signatures', () => {
  it('accepts a payload it signed', () => {
    expect(() => verifySignature(payload, signPayload(payload, secret), [secret])).not.toThrow();
  });

  it('rejects a tampered body', () => {
    const header = signPayload(payload, secret);
    expect(() => verifySignature(payload.replace('evt_1', 'evt_2'), header, [secret])).toThrow(WebhookSignatureError);
  });

  it('rejects the wrong secret and a missing header', () => {
    expect(() => verifySignature(payload, signPayload(payload, 'whsec_other'), [secret])).toThrow(
      /No signature matches/,
    );
    expect(() => verifySignature(payload, undefined, [secret])).toThrow(/Missing/);
    expect(() => verifySignature(payload, 'garbage', [secret])).toThrow(/timestamp/);
  });

  it('rejects old timestamps to stop replays', () => {
    const old = Math.floor(Date.now() / 1000) - 600;
    expect(() => verifySignature(payload, signPayload(payload, secret, old), [secret])).toThrow(/tolerance/);
  });

  it('accepts any of several secrets and any of several v1 values (secret rolling)', () => {
    const t = Math.floor(Date.now() / 1000);
    const good = signPayload(payload, secret, t).split('v1=')[1];
    const header = `t=${t},v1=${'0'.repeat(64)},v1=${good}`;
    expect(() => verifySignature(payload, header, [secret])).not.toThrow();
    expect(() => verifySignature(payload, signPayload(payload, secret), ['whsec_old', secret])).not.toThrow();
  });

  it('produces headers the official Stripe SDK accepts', () => {
    const stripe = new Stripe('sk_test_dummy');
    const event = stripe.webhooks.constructEvent(payload, signPayload(payload, secret), secret);
    expect(event.id).toBe('evt_1');
  });

  it('accepts headers made by the official Stripe SDK', () => {
    const stripe = new Stripe('sk_test_dummy');
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
    expect(() => verifySignature(payload, header, [secret])).not.toThrow();
  });
});

describe('StripeProvider webhook verification (test mode path, offline)', () => {
  it('maps a verified event and accepts either the platform or the Connect secret', async () => {
    const { StripeProvider } = await import('../src/server/payments/stripe-provider');
    const provider = await StripeProvider.create('sk_test_dummy', ['whsec_platform', 'whsec_connect']);
    const body = JSON.stringify({
      id: 'evt_connect',
      object: 'event',
      type: 'account.updated',
      created: 1_700_000_000,
      account: 'acct_123',
      data: { object: { id: 'acct_123', object: 'account' } },
    });
    const event = provider.verifyWebhook(Buffer.from(body), signPayload(body, 'whsec_connect'));
    expect(event).toEqual({
      id: 'evt_connect',
      type: 'account.updated',
      created: 1_700_000_000,
      account: 'acct_123',
      object: { id: 'acct_123', object: 'account' },
    });
    expect(() => provider.verifyWebhook(Buffer.from(body), signPayload(body, 'whsec_nope'))).toThrow(
      WebhookSignatureError,
    );
    expect(() => provider.verifyWebhook(Buffer.from(body), undefined)).toThrow(WebhookSignatureError);
  });
});
