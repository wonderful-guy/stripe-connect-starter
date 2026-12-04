import { describe, expect, it } from 'vitest';
import { ConfigError, describeKey, loadConfig, resolveMode } from '../src/server/config';

describe('mode and live-key guard', () => {
  it('runs in demo mode without a key', () => {
    const c = loadConfig({});
    expect(c.mode).toBe('demo');
    expect(c.port).toBe(4242);
    expect(c.publicUrl).toBe('http://localhost:4242');
    expect(c.stripeSecretKey).toBeNull();
  });

  it('uses test mode for test keys and restricted test keys', () => {
    expect(resolveMode({ STRIPE_SECRET_KEY: 'sk_test_123' })).toBe('test');
    expect(resolveMode({ STRIPE_SECRET_KEY: 'rk_test_123' })).toBe('test');
  });

  it('refuses to start with a live key', () => {
    expect(() => resolveMode({ STRIPE_SECRET_KEY: 'sk_live_123' })).toThrow(ConfigError);
    expect(() => resolveMode({ STRIPE_SECRET_KEY: 'rk_live_123' })).toThrow(/Refusing to start with a live Stripe key/);
    expect(() => resolveMode({ STRIPE_SECRET_KEY: 'sk_live_123', ALLOW_LIVE: 'true' })).toThrow(ConfigError);
  });

  it('allows a live key only with ALLOW_LIVE=1, a webhook secret and https', () => {
    const env = { STRIPE_SECRET_KEY: 'sk_live_123', ALLOW_LIVE: '1', STRIPE_WEBHOOK_SECRET: 'whsec_x' };
    expect(() => loadConfig(env)).toThrow(/https/);
    expect(loadConfig({ ...env, PUBLIC_URL: 'https://market.example.com/' })).toMatchObject({
      mode: 'live',
      publicUrl: 'https://market.example.com',
    });
  });

  it('requires a webhook secret whenever a key is set', () => {
    expect(() => loadConfig({ STRIPE_SECRET_KEY: 'sk_test_123' })).toThrow(/STRIPE_WEBHOOK_SECRET/);
    expect(() => loadConfig({ STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_WEBHOOK_SECRET: 'nope' })).toThrow(/whsec_/);
    const c = loadConfig({
      STRIPE_SECRET_KEY: 'sk_test_123',
      STRIPE_WEBHOOK_SECRET: 'whsec_a',
      STRIPE_CONNECT_WEBHOOK_SECRET: 'whsec_b',
    });
    expect(c.webhookSecrets).toEqual(['whsec_a', 'whsec_b']);
  });

  it('rejects keys that are not Stripe secret keys', () => {
    expect(() => resolveMode({ STRIPE_SECRET_KEY: 'pk_test_123' })).toThrow(ConfigError);
  });

  it('validates fee settings', () => {
    expect(loadConfig({ PLATFORM_FEE_BPS: '250', PLATFORM_FEE_FIXED: '30', PLATFORM_FEE_ON_TIPS: 'true' }).fee).toEqual(
      {
        bps: 250,
        fixed: 30,
        onTips: true,
      },
    );
    expect(() => loadConfig({ PLATFORM_FEE_BPS: '10.5' })).toThrow(/integer/);
    expect(() => loadConfig({ PLATFORM_FEE_BPS: '9000' })).toThrow(/between/);
  });

  it('never prints more than the key prefix', () => {
    expect(describeKey('sk_test_51abcdefSECRET')).toBe('sk_test_...');
    expect(describeKey(null)).toBe('none');
  });
});
