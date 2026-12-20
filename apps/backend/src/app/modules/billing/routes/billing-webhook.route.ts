import type { FastifyPluginCallback } from 'fastify';
import { BillingController } from '../controller';
import { logger } from '../../../logger';
import { runAcrossTenants } from '../../../lib/tenant-context';

const controller = new BillingController();

const billingWebhookRoute: FastifyPluginCallback = (fastify, _opts, done) => {
  fastify.post('/webhook', async (req, reply) => {
    const signature = (req.headers['stripe-signature'] as string) || '';
    const payload = req.body as string; // Raw string thanks to custom ContentTypeParser

    try {
      // Billing events belong to the platform's own Stripe account, so the stored event names no workspace.
      await runAcrossTenants(() => controller.handleWebhook(payload, signature));
      return reply.code(200).send({ received: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Webhook error: ${message}`);
      return reply.code(400).send({ error: message });
    }
  });

  done();
};

export default billingWebhookRoute;
