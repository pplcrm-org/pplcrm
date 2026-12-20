import { BaseRepository } from '../../../lib/base.repo';

export class WebhookEventsRepo extends BaseRepository<'webhook_events'> {
  constructor() {
    super('webhook_events');
  }

  /**
   * Stores a Stripe event for the background worker, with status 'pending'. An event whose
   * `stripe_event_id` is already stored is left as it is: Stripe delivers some events twice.
   */
  public async insertPendingStripeEvent(input: {
    stripe_event_id: string;
    type: string;
    payload: string;
    max_attempts: number;
  }): Promise<void> {
    await this.db
      .insertInto('webhook_events')
      .values({
        stripe_event_id: input.stripe_event_id,
        type: input.type,
        payload: input.payload,
        status: 'pending',
        max_attempts: input.max_attempts,
      })
      .onConflict((oc) => oc.column('stripe_event_id').doNothing())
      .execute();
  }
}
