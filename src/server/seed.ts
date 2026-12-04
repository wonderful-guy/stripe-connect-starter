import type { AppContext } from './app';

/**
 * Sample data for demo mode. It goes through the same path as real usage:
 * sellers are created through the API layer, onboard on the fake hosted form,
 * buyers pay through fake Checkout, and every money movement reaches the
 * ledger through signed webhooks. All names are made up.
 */
export async function seedDemoData(ctx: AppContext): Promise<boolean> {
  const { fake, marketplace: m } = ctx;
  if (!fake || m.sellers().length > 0) return false;

  const maya = await m.createSeller({
    name: 'Maya Chen',
    email: 'maya@example.com',
    headline: 'Dog walking and pet sitting in Echo Park',
  });
  const leo = await m.createSeller({
    name: 'Leo Park',
    email: 'leo@example.com',
    headline: 'Mobile bike repair, same day',
  });
  await m.createSeller({
    name: 'Ana Ruiz',
    email: 'ana@example.com',
    headline: 'Portrait and event photography',
  });

  fake.completeOnboarding(maya.stripeAccountId!);
  fake.completeOnboarding(leo.stripeAccountId!);
  await ctx.settle();

  const pay = async (slug: string, amount: number, tip: number) => {
    const { url, paymentId } = await m.createCheckout({ sellerSlug: slug, amount, tip });
    const { paymentIntentId } = fake.payCheckoutSession(url.split('/').pop()!);
    return { paymentId, paymentIntentId };
  };

  await pay(maya.slug, 4500, 900);
  await pay(maya.slug, 3000, 0);
  const refunded = await pay(maya.slug, 6000, 1200);
  await pay(leo.slug, 8500, 1000);
  await pay(leo.slug, 12000, 0);
  const disputed = await pay(leo.slug, 2500, 500);
  await ctx.settle();

  await m.requestRefund(refunded.paymentId, { amount: 2000 });
  // A dispute the platform won. It still cost the $15 dispute fee, which is
  // what destination charges mean: the platform carries disputes.
  const dispute = fake.createDispute(disputed.paymentIntentId, 'product_not_received');
  await ctx.settle();
  fake.closeDispute(dispute.id, 'won');
  await ctx.settle();

  const payout = fake.createPayout(maya.stripeAccountId!, 5000);
  fake.settlePayout(payout.id, 'paid');

  // One checkout that the buyer opened and never finished.
  await m.createCheckout({ sellerSlug: leo.slug, amount: 4000, tip: 0 });
  await ctx.settle();
  return true;
}
