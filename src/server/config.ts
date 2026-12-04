export type Mode = 'demo' | 'test' | 'live';

export interface FeeConfig {
  /** Platform fee in basis points (1000 = 10%). */
  bps: number;
  /** Fixed platform fee in minor units, added per payment. */
  fixed: number;
  /** When false, tips go to the seller in full and the fee is taken from the base amount only. */
  onTips: boolean;
}

export interface Config {
  mode: Mode;
  port: number;
  publicUrl: string;
  databasePath: string;
  currency: string;
  country: string;
  fee: FeeConfig;
  stripeSecretKey: string | null;
  /** Signing secrets accepted on /webhooks/stripe. Platform endpoint first, Connect endpoint second. */
  webhookSecrets: string[];
  seedDemoData: boolean;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

type Env = Record<string, string | undefined>;

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^-?\d+$/.test(raw.trim())) throw new ConfigError(`${name} must be an integer, got "${raw}"`);
  const value = Number(raw);
  if (value < min || value > max) throw new ConfigError(`${name} must be between ${min} and ${max}, got ${value}`);
  return value;
}

function bool(env: Env, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === '') return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new ConfigError(`${name} must be true or false, got "${env[name]}"`);
}

/**
 * Works out the mode from the key prefix. No key means demo mode.
 * Live keys are refused unless ALLOW_LIVE=1, so a copied production .env
 * can never quietly move real money from a starter project.
 */
export function resolveMode(env: Env): Mode {
  const key = env.STRIPE_SECRET_KEY?.trim();
  if (!key) return 'demo';
  if (/^(sk|rk)_test_/.test(key)) return 'test';
  if (/^(sk|rk)_live_/.test(key)) {
    if (env.ALLOW_LIVE?.trim() !== '1') {
      throw new ConfigError(
        'Refusing to start with a live Stripe key. This starter is meant for test mode. ' +
          'Set ALLOW_LIVE=1 only after you have gone through the production checklist in the README.',
      );
    }
    return 'live';
  }
  throw new ConfigError('STRIPE_SECRET_KEY must start with sk_test_, rk_test_, sk_live_ or rk_live_.');
}

export function loadConfig(env: Env = process.env): Config {
  const mode = resolveMode(env);
  const port = int(env, 'PORT', 4242, 0, 65535);
  const publicUrl = (env.PUBLIC_URL?.trim() || `http://localhost:${port}`).replace(/\/+$/, '');
  if (!/^https?:\/\//.test(publicUrl)) throw new ConfigError('PUBLIC_URL must start with http:// or https://');
  if (mode === 'live' && !publicUrl.startsWith('https://')) {
    throw new ConfigError('PUBLIC_URL must use https in live mode.');
  }

  const webhookSecrets = [env.STRIPE_WEBHOOK_SECRET, env.STRIPE_CONNECT_WEBHOOK_SECRET]
    .map((s) => s?.trim())
    .filter((s): s is string => Boolean(s));
  if (mode !== 'demo') {
    if (webhookSecrets.length === 0) {
      throw new ConfigError(
        'STRIPE_WEBHOOK_SECRET is required when STRIPE_SECRET_KEY is set. ' +
          'Run `stripe listen --forward-to localhost:4242/webhooks/stripe` and copy the whsec_ value it prints.',
      );
    }
    for (const s of webhookSecrets) {
      if (!s.startsWith('whsec_')) throw new ConfigError('Webhook signing secrets must start with whsec_.');
    }
  }

  const currency = (env.CURRENCY?.trim() || 'usd').toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) throw new ConfigError('CURRENCY must be a three letter ISO code.');
  const country = (env.CONNECT_COUNTRY?.trim() || 'us').toLowerCase();
  if (!/^[a-z]{2}$/.test(country)) throw new ConfigError('CONNECT_COUNTRY must be a two letter ISO code.');

  return {
    mode,
    port,
    publicUrl,
    databasePath: env.DATABASE_PATH?.trim() || './data/app.db',
    currency,
    country,
    fee: {
      bps: int(env, 'PLATFORM_FEE_BPS', 1000, 0, 5000),
      fixed: int(env, 'PLATFORM_FEE_FIXED', 0, 0, 100_000),
      onTips: bool(env, 'PLATFORM_FEE_ON_TIPS', false),
    },
    stripeSecretKey: mode === 'demo' ? null : env.STRIPE_SECRET_KEY?.trim() ?? null,
    webhookSecrets,
    seedDemoData: bool(env, 'SEED_DEMO_DATA', true),
  };
}

/** For logs and the health endpoint. Never prints more than the key prefix. */
export function describeKey(key: string | null): string {
  if (!key) return 'none';
  const match = /^(sk|rk)_(test|live)_/.exec(key);
  return match ? `${match[0]}...` : 'unrecognized';
}
