import { BaseRepository } from '../../../lib/base.repo';

/** One user's list of From addresses whose remote images always load. */
export class EmailImageSendersRepo extends BaseRepository<'email_image_senders'> {
  constructor() {
    super('email_image_senders');
  }

  public async listForUser(tenant_id: string, user_id: string): Promise<string[]> {
    const rows = await this.getSelect()
      .select('sender_email')
      .where('tenant_id', '=', tenant_id)
      .where('user_id', '=', user_id)
      .orderBy('sender_email')
      .execute();
    return rows.map((row) => row.sender_email);
  }

  public async allow(tenant_id: string, user_id: string, sender_email: string): Promise<void> {
    await this.getInsert()
      .values({ tenant_id, user_id, sender_email })
      .onConflict((oc) => oc.columns(['tenant_id', 'user_id', 'sender_email']).doNothing())
      .execute();
  }

  public async remove(tenant_id: string, user_id: string, sender_email: string): Promise<void> {
    await this.getDelete()
      .where('tenant_id', '=', tenant_id)
      .where('user_id', '=', user_id)
      .where('sender_email', '=', sender_email)
      .execute();
  }
}
