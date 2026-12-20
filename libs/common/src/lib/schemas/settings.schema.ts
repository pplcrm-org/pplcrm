import { z } from 'zod';

import { ReauthProofObj } from './auth.schema';

/** The workspace rule that every member confirms a new device with an emailed code. On only when stored as `true`. */
export const MFA_REQUIRED_SETTING_KEY = 'access.mfa_required';

export const SettingsObj = z.object({
  id: z.string().optional(),
  tenant_id: z.string().optional(),
  campaign_id: z.string().optional(),
  createdby_id: z.string().optional(),
  updatedby_id: z.string().optional(),
  key: z.string().optional(),
  value: z.unknown().optional(),
});

export const SettingsEntryObj = z.object({
  key: z.string().min(1),
  value: z.unknown(),
});

export const UpsertSettingsInputObj = z.object({
  entries: z.array(SettingsEntryObj).min(1),
  /** Needed only to turn `MFA_REQUIRED_SETTING_KEY` off. */
  reauth: ReauthProofObj.optional(),
});
