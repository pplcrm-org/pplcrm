import { volunteerLinkEmail } from './messages/supporter';
import type { Kysely, Transaction } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { textableNumber } from '../sms/phone';
import { SmsService } from '../sms/sms.service';
import { MAX_MAIL_WAIT_MS } from './send-or-drop';
import { TransactionalEmailService } from './transactional-mail.service';

export interface VolunteerLinkSendResult {
  email: boolean;
  sms: boolean;
  /** The person has a mobile number, but a limit on text messages is reached, so no text goes. */
  sms_limit_reached: boolean;
}

interface NotifyVolunteerOfLinkInput {
  tenant_id: string;
  person: { first_name: string | null; email: string | null; mobile: string | null };
  orgName: string;
  /** What the link opens, in the volunteer's words — e.g. 'delivery route' or 'canvassing turf'. */
  kindLabel: string;
  /** Route/turf display name, shown in the email. */
  itemName: string;
  url: string;
}

/**
 * Send a volunteer their personal companion link by email and/or SMS — whichever
 * contacts are on file — through the transactional outbox, inside the caller's
 * transaction (so an assignment that rolls back sends nothing). Returns which
 * channels were enqueued; both false means staff must share the link manually. A
 * limit on texts stops only the text, never the assignment.
 *
 * The link is personal: the companion gate verifies the holder against these same
 * contacts (see pplcrm-companion-access), which is why the message tells them
 * they'll confirm a code on first open.
 */
export async function notifyVolunteerOfLink(
  input: NotifyVolunteerOfLinkInput,
  trx: Transaction<Models> | Kysely<Models>,
): Promise<VolunteerLinkSendResult> {
  const email = input.person.email?.trim() || null;
  const sms = textableNumber(input.person.mobile);

  if (email) {
    await new TransactionalEmailService().enqueueMail(
      {
        to: email,
        ...volunteerLinkEmail({
          firstName: input.person.first_name,
          orgName: input.orgName,
          kindLabel: input.kindLabel,
          itemName: input.itemName,
          url: input.url,
        }),
        tenant_id: input.tenant_id,
        fromOrganization: true,
        // Over the workspace's hourly email limit it waits instead of being dropped: the organizer was
        // told the link is on its way, and the volunteer cannot start without it.
        retryCappedUntil: new Date(Date.now() + MAX_MAIL_WAIT_MS),
      },
      trx,
    );
  }

  let textLimitReached = false;
  if (sms) {
    const text = await new SmsService().enqueueSms(
      {
        to: sms,
        body: `${input.orgName}: your ${input.kindLabel} is ready. Open your personal link: ${input.url}`,
        tenant_id: input.tenant_id,
      },
      trx,
    );
    textLimitReached = text.status === 'limit';
  }

  return { email: email != null, sms: sms != null && !textLimitReached, sms_limit_reached: textLimitReached };
}
