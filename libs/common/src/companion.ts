/**
 * Entry point for the volunteer phone app (`@common/companion`). It names only what that app uses, so
 * a volunteer on a weak signal does not download the rest of the shared library. The phone app must
 * import from here, never from `@common`; its ESLint config enforces that.
 */
export {
  COMPANION_OPS_MAX_PER_BATCH,
  COMPANION_SURVEY_NOTES_MAX,
  COMPANION_SURVEY_PHONE_MAX,
  CompanionOpObj,
  CompanionSurveyObj,
  KNOCK_RESPONSES,
  SURVEY_RESPONSES,
  KNOCK_RESPONSE_LABELS,
  KNOCK_RESPONSE_TO_STANCE,
  LOCATION_PING_INTERVAL_MS,
  SUPPORT_LEVEL_TO_STANCE,
  VOTED_STATUSES,
} from './lib/schemas/canvassing.schema';
export type {
  CanvassStance,
  CompanionDoorOutcome,
  CompanionHousehold,
  CompanionLastKnock,
  CompanionOpAck,
  CompanionOpType,
  CompanionPerson,
  CompanionPersonResult,
  CompanionSegmentClaim,
  CompanionSurveyPrefill,
  CompanionTurfChoice,
  CompanionTurfChoices,
  CompanionTurfPayload,
  CompanionYardSign,
  KnockResponse,
  TurfMode,
} from './lib/schemas/canvassing.schema';

export type {
  CompanionAccessKind,
  CompanionAccessPayload,
  CompanionApprovalPayload,
  CompanionJoinAttachResult,
  CompanionJoinStartResult,
  CompanionJoinStartType,
  CompanionOrganizerPayload,
  CompanionOrganizerPending,
  CompanionVerifyChannel,
  CompanionVerifyConfirmResult,
  CompanionVerifyKind,
} from './lib/schemas/companion-access.schema';

/** The one rule for a complete email address, the same as in the CRM and on the server. */
export { emailSchema } from './lib/schemas/core.schema';

export { JOIN_CODE_ALPHABET, JOIN_CODE_LENGTH } from './lib/schemas/join-codes.schema';

export { SUPPORT_LEVEL_LABELS } from './lib/schemas/campaigns.schema';
export type { SupportLevel } from './lib/schemas/campaigns.schema';

export { haversineKm, type LatLng } from './lib/geo/haversine';
export { orderForWalk, simplifyPath, streetKeyOf, streetNumberValue } from './lib/geo/walk-order';
