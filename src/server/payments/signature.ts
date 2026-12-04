import { createHmac, timingSafeEqual } from 'node:crypto';
import { WebhookSignatureError } from './provider';

/**
 * Stripe's webhook signature scheme:
 *   Stripe-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, `${t}.${rawBody}`)>
 * The header may carry several v1 values while a secret is being rolled.
 *
 * The fake uses this to sign events, and demo mode uses it to verify them.
 * Test mode uses the official SDK instead. A test checks that both agree.
 */

export const DEFAULT_TOLERANCE_SECONDS = 300;

export function computeSignature(payload: string | Buffer, secret: string, timestamp: number): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(payload).digest('hex');
}

export function signPayload(
  payload: string | Buffer,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000),
): string {
  return `t=${timestamp},v1=${computeSignature(payload, secret, timestamp)}`;
}

export function parseSignatureHeader(header: string): { timestamp: number; signatures: string[] } {
  let timestamp = NaN;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === 't') timestamp = Number(value);
    else if (key === 'v1') signatures.push(value);
  }
  return { timestamp, signatures };
}

export function verifySignature(
  payload: Buffer | string,
  header: string | undefined,
  secrets: string[],
  options: { toleranceSeconds?: number; now?: number } = {},
): void {
  if (!header) throw new WebhookSignatureError('Missing Stripe-Signature header');
  const { timestamp, signatures } = parseSignatureHeader(header);
  if (!Number.isFinite(timestamp)) throw new WebhookSignatureError('Signature header has no timestamp');
  if (signatures.length === 0) throw new WebhookSignatureError('Signature header has no v1 signature');

  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (tolerance > 0 && Math.abs(now - timestamp) > tolerance) {
    throw new WebhookSignatureError('Signature timestamp is outside the tolerance window');
  }

  for (const secret of secrets) {
    const expected = Buffer.from(computeSignature(payload, secret, timestamp), 'hex');
    for (const sig of signatures) {
      if (!/^[0-9a-f]+$/i.test(sig)) continue;
      const given = Buffer.from(sig, 'hex');
      if (given.length === expected.length && timingSafeEqual(given, expected)) return;
    }
  }
  throw new WebhookSignatureError('No signature matches the expected signature for the payload');
}
