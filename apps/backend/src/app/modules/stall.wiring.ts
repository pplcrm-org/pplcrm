import { CompanionSessionsRepo } from './companion-access/repositories/companion-sessions.repo';
import { CompanionVolunteersRepo } from './companion-access/repositories/companion-volunteers.repo';
import { JoinCodesRepo } from './companion-access/repositories/join-codes.repo';
import { OrganizerTokensRepo } from './companion-access/repositories/organizer-tokens.repo';
import { NotificationsRepo } from './notifications/repositories/notifications.repo';
import { StallController } from './stall/controller';
import { WebFormsController } from './web-forms/controller';

/**
 * Builds sign-up sheet mode with the pieces it needs from other modules.
 *
 * The stall module may not import web-forms, companion-access or notifications, so it declares what
 * it calls in `stall/ports.ts` and this file, which belongs to no module, supplies the real objects.
 * `modules/trpc.ts` and `routes.ts` both use the one controller made here.
 */
export function createStallController(): StallController {
  return new StallController({
    webForms: new WebFormsController(),
    joinCodesRepo: new JoinCodesRepo(),
    sessionsRepo: new CompanionSessionsRepo(),
    volunteersRepo: new CompanionVolunteersRepo(),
    organizerTokensRepo: new OrganizerTokensRepo(),
    notificationsRepo: new NotificationsRepo(),
  });
}

export const stallController = createStallController();
