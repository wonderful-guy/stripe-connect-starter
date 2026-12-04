import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from 'express';
import { describeKey, type Config } from './config';
import { Db } from './db';
import { demoRoutes } from './demo-routes';
import { Marketplace, AppError } from './marketplace';
import { FakeStripe } from './payments/fake-stripe';
import { WebhookSignatureError, type PaymentsProvider } from './payments/provider';
import { StripeProvider } from './payments/stripe-provider';
import { createEventHandler, WebhookInbox } from './webhooks';

export interface AppContext {
  config: Config;
  db: Db;
  provider: PaymentsProvider;
  fake: FakeStripe | null;
  marketplace: Marketplace;
  inbox: WebhookInbox;
  app: Express;
  /** Waits until every fake delivery and every due webhook has been processed. */
  settle(): Promise<void>;
}

export interface CreateAppOptions {
  /** Pass a provider to use instead of the one picked from config (tests). */
  provider?: PaymentsProvider;
  fakeAutoDeliver?: boolean;
  inboxBaseDelayMs?: number;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
  /** Serve the built client from this folder. Skipped when it does not exist. */
  clientDir?: string | null;
  /** Extra middleware mounted before the SPA fallback (Vite in dev). */
  beforeFallback?: RequestHandler[];
}

export async function createApp(config: Config, options: CreateAppOptions = {}): Promise<AppContext> {
  const log = options.logger ?? console;
  const db = new Db(config.databasePath);

  let fake: FakeStripe | null = null;
  let provider: PaymentsProvider;
  if (options.provider) {
    provider = options.provider;
    if (provider instanceof FakeStripe) fake = provider;
  } else if (config.mode === 'demo') {
    fake = new FakeStripe(db, {
      publicUrl: config.publicUrl,
      currency: config.currency,
      autoDeliver: options.fakeAutoDeliver ?? true,
    });
    provider = fake;
  } else {
    provider = await StripeProvider.create(config.stripeSecretKey!, config.webhookSecrets);
  }

  const marketplace = new Marketplace(db, provider, config);
  const inbox = new WebhookInbox(db, createEventHandler(marketplace), {
    baseDelayMs: options.inboxBaseDelayMs ?? 1000,
    onError: (event, err) => log.warn(`webhook ${event.type} ${event.id} failed: ${(err as Error).message}`),
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  // Webhooks first, with the raw body. Signature verification needs the exact
  // bytes Stripe signed, so no JSON parser may touch this route.
  app.post('/webhooks/stripe', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    let event;
    try {
      event = provider.verifyWebhook(body, req.header('stripe-signature'));
    } catch (err) {
      if (err instanceof WebhookSignatureError) {
        res.status(400).json({ error: 'invalid_signature', message: err.message });
        return;
      }
      throw err;
    }
    const fresh = inbox.ingest(event);
    // Answer before doing any work. Stripe only needs to know we have it.
    res.status(200).json({ received: true, duplicate: !fresh });
    inbox.kick();
  });

  app.use(express.json({ limit: '100kb' }));
  // Express 5 forwards rejected promises from async handlers to the error handler.

  app.get('/api/health', (_req, res) => {
    db.get('SELECT 1');
    res.json({ ok: true, mode: config.mode, provider: provider.kind, key: describeKey(config.stripeSecretKey) });
  });

  app.get('/api/config', (_req, res) => {
    res.json({ mode: config.mode, currency: config.currency, fee: config.fee, publicUrl: config.publicUrl });
  });

  // Sellers
  app.get('/api/sellers', (_req, res) => {
    res.json(marketplace.sellers().map((s) => ({ ...s, email: undefined })));
  });
  app.post('/api/sellers', async (req, res) => {
    res.status(201).json(await marketplace.createSeller(req.body ?? {}));
  });
  app.get('/api/sellers/:id', async (req, res) => {
    res.json(await marketplace.sellerDashboard(String(req.params.id)));
  });
  app.post('/api/sellers/:id/onboarding-link', async (req, res) => {
    res.json(await marketplace.onboardingLink(String(req.params.id)));
  });

  // Stripe sends the seller here when an Account Link expired or was reused.
  app.get('/onboarding/refresh/:id', async (req, res) => {
    const { url } = await marketplace.onboardingLink(String(req.params.id));
    res.redirect(303, url);
  });
  // Returning does not mean onboarding is done. Read the account again; the
  // account.updated webhook keeps it current after that.
  app.get('/onboarding/return/:id', async (req, res) => {
    const seller = marketplace.seller(String(req.params.id));
    if (seller.stripeAccountId) {
      await marketplace.syncAccount(seller.stripeAccountId).catch((err: unknown) => {
        log.warn(`could not refresh account ${seller.stripeAccountId}: ${(err as Error).message}`);
      });
    }
    res.redirect(303, `/sellers/${seller.id}?onboarding=returned`);
  });

  // Public seller page and checkout
  app.get('/api/public/sellers/:slug', (req, res) => {
    const s = marketplace.sellerBySlug(String(req.params.slug));
    res.json({ slug: s.slug, name: s.name, headline: s.headline, acceptsPayments: s.onboardingStatus === 'active' });
  });
  app.post('/api/checkout', async (req, res) => {
    res.status(201).json(await marketplace.createCheckout(req.body ?? {}));
  });
  // The success page polls this. Status only changes when the webhook lands.
  app.get('/api/checkout-sessions/:id', (req, res) => {
    const p = marketplace.paymentBySession(String(req.params.id));
    const seller = marketplace.seller(p.sellerId);
    res.json({ ...p, sellerName: seller.name, sellerSlug: seller.slug });
  });

  // Platform admin
  app.get('/api/admin/summary', (_req, res) => {
    res.json(marketplace.summary());
  });
  app.get('/api/admin/payments', (_req, res) => {
    res.json(marketplace.adminPayments());
  });
  app.post('/api/payments/:id/refunds', async (req, res) => {
    res.status(201).json(await marketplace.requestRefund(String(req.params.id), req.body ?? {}));
  });
  app.get('/api/admin/disputes', (_req, res) => {
    res.json(marketplace.disputes());
  });
  app.get('/api/admin/ledger', (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 50, 500);
    const account = typeof req.query.account === 'string' ? req.query.account : undefined;
    const labels: Record<string, string> = {};
    for (const s of marketplace.sellers()) {
      if (s.stripeAccountId) labels[`seller:${s.stripeAccountId}:balance`] = `${s.name} (seller balance)`;
    }
    res.json({
      labels,
      balances: marketplace.ledger.balances(),
      trialBalance: marketplace.ledger.trialBalance(),
      transactions: marketplace.ledger.recent(limit, account),
    });
  });
  app.get('/api/admin/reconciliation', async (_req, res) => {
    res.json(await marketplace.reconciliation());
  });
  app.get('/api/admin/webhooks', (_req, res) => {
    res.json(inbox.list());
  });
  app.post('/api/admin/webhooks/:id/retry', (req, res) => {
    res.json({ retried: inbox.retry(String(req.params.id)) });
  });

  if (fake) app.use(demoRoutes({ fake, marketplace, settle: () => settle() }));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'No such endpoint.' });
  });

  for (const mw of options.beforeFallback ?? []) app.use(mw);

  const clientDir = options.clientDir === undefined ? defaultClientDir() : options.clientDir;
  if (clientDir && existsSync(resolve(clientDir, 'index.html'))) {
    app.use(express.static(clientDir, { index: false, maxAge: '1h' }));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(resolve(clientDir, 'index.html'));
    });
  }

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'invalid_json', message: 'Request body is not valid JSON.' });
      return;
    }
    // Errors from Stripe (or the fake) carry a statusCode and a safe message.
    const e = err as { statusCode?: unknown; message?: unknown; type?: unknown };
    if (typeof e.statusCode === 'number' && typeof e.message === 'string') {
      log.warn(`payment provider error: ${e.message}`);
      res.status(e.statusCode >= 500 ? 502 : 400).json({ error: 'provider_error', message: e.message });
      return;
    }
    log.error(err);
    res.status(500).json({ error: 'internal', message: 'Something went wrong.' });
  };
  app.use(errorHandler);

  async function settle(): Promise<void> {
    for (let i = 0; i < 20; i++) {
      if (fake) await fake.flush();
      await inbox.drain();
      if (!fake || fake.pendingEvents().every((e) => e.delivery.attempts > 0)) break;
    }
  }

  return { config, db, provider, fake, marketplace, inbox, app, settle };
}

function defaultClientDir(): string {
  // dist/server/index.js -> dist/client
  return resolve(dirname(fileURLToPath(import.meta.url)), '../client');
}

export interface RunningServer {
  server: Server;
  url: string;
  close(): Promise<void>;
}

/** Starts listening and points the fake's webhook deliveries at this server. */
export function listen(ctx: AppContext, port: number, host?: string): Promise<RunningServer> {
  return new Promise((resolvePromise, reject) => {
    const onListening = () => {
      const addr = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${addr.port}`;
      ctx.fake?.setWebhookEndpoint(`${url}/webhooks/stripe`);
      ctx.inbox.start();
      resolvePromise({
        server,
        url,
        close: () =>
          new Promise<void>((done) => {
            ctx.inbox.stop();
            ctx.fake?.setWebhookEndpoint(null);
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    };
    // No host means all interfaces, IPv4 and IPv6, so both localhost forms work.
    const server = host ? ctx.app.listen(port, host, onListening) : ctx.app.listen(port, onListening);
    server.on('error', reject);
  });
}
