import { createApp, listen, type AppContext, type RunningServer } from '../src/server/app';
import { loadConfig } from '../src/server/config';

export interface TestApp {
  ctx: AppContext;
  server: RunningServer;
  url: string;
  api<T = unknown>(path: string, init?: { method?: string; body?: unknown }): Promise<{ status: number; body: T }>;
  close(): Promise<void>;
}

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

export async function startDemoApp(
  options: { fakeAutoDeliver?: boolean; env?: Record<string, string> } = {},
): Promise<TestApp> {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    PORT: '0',
    PUBLIC_URL: 'http://localhost:4242',
    ...options.env,
  });
  const ctx = await createApp(config, {
    clientDir: null,
    fakeAutoDeliver: options.fakeAutoDeliver ?? true,
    inboxBaseDelayMs: 0,
    logger: quiet,
  });
  const server = await listen(ctx, 0, '127.0.0.1');
  const api = async <T>(path: string, init: { method?: string; body?: unknown } = {}) => {
    const res = await fetch(server.url + path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: init.body === undefined ? {} : { 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
  };
  return {
    ctx,
    server,
    url: server.url,
    api,
    close: async () => {
      await server.close();
      ctx.db.close();
    },
  };
}

/** Creates a seller through the API and completes onboarding on the fake hosted form. */
export async function onboardedSeller(
  app: TestApp,
  name = 'Test Seller',
): Promise<{ id: string; slug: string; accountId: string }> {
  const created = await app.api<{ id: string; slug: string; stripeAccountId: string }>('/api/sellers', {
    body: { name, email: `${name.toLowerCase().replace(/\W+/g, '.')}@example.com`, headline: 'Test' },
  });
  if (created.status !== 201) throw new Error(`seller create failed: ${JSON.stringify(created.body)}`);
  app.ctx.fake!.completeOnboarding(created.body.stripeAccountId);
  await app.ctx.settle();
  return { id: created.body.id, slug: created.body.slug, accountId: created.body.stripeAccountId };
}

export const sessionIdFromUrl = (url: string): string => url.split('/').pop()!;
