import type { Transaction } from 'kysely';

import type { FormField } from '../../../../../../libs/common/src';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import type { PublicTenant } from '../../lib/public-tenant';
import type { StallOrigin } from '../../lib/stall-origin';

/**
 * What sign-up sheet mode needs from the rest of the backend, described by shape.
 *
 * A backend module may not import another module (`local/no-new-cross-module-import`). This module
 * needs three of them: web-forms saves each entry as a form submission, companion-access says which
 * volunteer's tablet is asking and owns the join code behind a link, and notifications tells admins.
 * So the module declares the few methods it calls, and `modules/stall.wiring.ts`, which is outside
 * every module, hands it the real objects.
 */

/** The form as the public page shows it, or the fact that it takes no entries now. */
export type StallFormPage =
  | { status: 'closed' }
  | {
      status: 'open';
      form: {
        name: string;
        description: string | null;
        submit_label: string | null;
        thanks_title: string | null;
        thanks_body: string | null;
        fields: FormField[];
      };
    };

/** The submission logic of public web forms (`WebFormsController`). */
export interface StallFormsPort {
  getPublicFormBySlug(slug: string, tenantId: string): Promise<StallFormPage>;
  isClosedToVisitors(form: { tenant_id: string; campaign_id: string }): Promise<boolean>;
  submitFormPublic(
    tenant: PublicTenant,
    slug: string,
    rawBody: unknown,
    clientIp: string,
    opts?: { fromSignUpSheet?: boolean; skipBotCheck?: boolean; origin?: StallOrigin },
  ): Promise<unknown>;
}

/** The join code a stall link owns, which is what the volunteer gate checks (`JoinCodesRepo`). */
export interface StallJoinCodesPort {
  resolveByCode(code: string): Promise<{ id: string; tenant_id: string } | null>;
  createCode(
    input: {
      tenant_id: string;
      campaign_id: string | null;
      turf_id: string | null;
      label: string | null;
      expires_at: Date | null;
      user_id: string;
    },
    trx?: Transaction<Models>,
  ): Promise<{ id: string; code: string }>;
  setStatus(
    input: { tenant_id: string; id: string; status: 'active' | 'revoked'; user_id: string },
    trx?: Transaction<Models>,
  ): Promise<void>;
}

/** Volunteer device sessions (`CompanionSessionsRepo`). */
export interface StallSessionsPort {
  findByTokenHash(tokenHash: string): Promise<{
    id: string;
    tenant_id: string;
    volunteer_id: string;
    expires_at: Date;
    revoked_at: Date | null;
  } | null>;
}

/** Volunteers (`CompanionVolunteersRepo`). */
export interface StallVolunteersPort {
  findById(input: { tenant_id: string; id: string }): Promise<{ id: string; person_id: string; status: string } | null>;
}

/** Organizer links made for a join code (`OrganizerTokensRepo`). */
export interface StallOrganizerTokensPort {
  revokeForJoinCode(input: { tenant_id: string; join_code_id: string }, trx?: Transaction<Models>): Promise<void>;
}

/** The notification bell (`NotificationsRepo`). */
export interface StallNotificationsPort {
  pushNotification(
    input: { tenant_id: string; user_id: string; title: string; message: string; type: string; link?: string | null },
    trx?: Transaction<Models>,
  ): Promise<unknown>;
}

/** Everything `StallController` is given when it is built. */
export interface StallDependencies {
  webForms: StallFormsPort;
  joinCodesRepo: StallJoinCodesPort;
  sessionsRepo: StallSessionsPort;
  volunteersRepo: StallVolunteersPort;
  organizerTokensRepo: StallOrganizerTokensPort;
  notificationsRepo: StallNotificationsPort;
}
