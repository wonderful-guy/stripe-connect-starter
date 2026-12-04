import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RequestHandler } from 'express';
import { createApp, listen } from './app';
import { ConfigError, describeKey, loadConfig } from './config';
import { seedDemoData } from './seed';

async function main(): Promise<void> {
  const dev = process.argv.includes('--dev');
  if (existsSync('.env')) process.loadEnvFile('.env');

  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`\nConfiguration error: ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  let beforeFallback: RequestHandler[] = [];
  if (dev) {
    // Hot reload: Vite runs inside this server, so dev is still one port.
    const { createServer } = await import('vite');
    const vite = await createServer({
      configFile: resolve('src/client/vite.config.ts'),
      server: { middlewareMode: true },
      appType: 'spa',
    });
    beforeFallback = [vite.middlewares as unknown as RequestHandler];
  }

  const ctx = await createApp(config, { clientDir: dev ? null : undefined, beforeFallback });
  const running = await listen(ctx, config.port);

  if (config.mode === 'demo' && config.seedDemoData) {
    if (await seedDemoData(ctx)) console.log('Seeded demo sellers and payments.');
  }

  const modeLine = {
    demo: 'Demo mode (built-in fake Stripe, no keys needed)',
    test: `Stripe test mode (key ${describeKey(config.stripeSecretKey)})`,
    live: `LIVE MODE (key ${describeKey(config.stripeSecretKey)}). Real money moves.`,
  }[config.mode];
  console.log(`\nstripe-connect-starter running on ${config.publicUrl}`);
  console.log(`  ${modeLine}`);
  console.log(`  Webhook endpoint: ${config.publicUrl}/webhooks/stripe`);
  if (config.mode === 'test') {
    console.log(`  Forward events with: stripe listen --forward-to localhost:${config.port}/webhooks/stripe`);
  }
  console.log('');

  const shutdown = () => {
    void running.close().then(() => {
      ctx.db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
