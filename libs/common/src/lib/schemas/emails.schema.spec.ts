import { describe, it, expect } from 'vitest';
import {
  folderIdSchema,
  MAX_EMAIL_FIELD_BYTES,
  MAX_EMAIL_SUBJECT_LENGTH,
  regularFolderIdSchema,
  SaveDraftObj,
} from './emails.schema';
import { ALL_FOLDER_IDS, EMAIL_FOLDERS } from '../emails';

// With the email_folders table dropped, these schemas are the application-side
// guard (alongside the chk_emails_folder_id CHECK constraint) that keeps
// garbage folder ids out of emails.folder_id.
describe('folder id schemas', () => {
  const realIds = EMAIL_FOLDERS.filter((f) => !f.is_virtual).map((f) => f.id);
  const virtualIds = EMAIL_FOLDERS.filter((f) => f.is_virtual).map((f) => f.id);

  it('regularFolderIdSchema accepts every real (storable) folder id', () => {
    for (const id of realIds) {
      expect(regularFolderIdSchema.safeParse(id).success).toBe(true);
    }
  });

  it('regularFolderIdSchema rejects virtual folder ids — they are query filters, never storage', () => {
    for (const id of virtualIds) {
      expect(regularFolderIdSchema.safeParse(id).success).toBe(false);
    }
  });

  it('regularFolderIdSchema rejects unknown ids and non-strings', () => {
    expect(regularFolderIdSchema.safeParse('999').success).toBe(false);
    expect(regularFolderIdSchema.safeParse('').success).toBe(false);
    expect(regularFolderIdSchema.safeParse(10).success).toBe(false);
  });

  it('folderIdSchema accepts every folder id, real and virtual', () => {
    for (const id of ALL_FOLDER_IDS) {
      expect(folderIdSchema.safeParse(id).success).toBe(true);
    }
  });

  it('folderIdSchema rejects unknown ids', () => {
    expect(folderIdSchema.safeParse('999').success).toBe(false);
  });
});

// inbox-edge-6: a draft was limited to 100,000 characters while the same message could be sent.
describe('SaveDraftObj', () => {
  const accepts = (length: number) => SaveDraftObj.safeParse({ campaignId: '1', html: 'x'.repeat(length) }).success;

  it('accepts a body as large as a send does, and no larger', () => {
    expect(accepts(200_000)).toBe(true);
    expect(accepts(MAX_EMAIL_FIELD_BYTES)).toBe(true);
    expect(accepts(MAX_EMAIL_FIELD_BYTES + 1)).toBe(false);
  });

  // shared2-6: a draft with an unfinished address, or a subject the compose window accepts, was refused.
  it('accepts an unfinished address, up to 320 characters', () => {
    const withAddresses = (entry: string) =>
      SaveDraftObj.safeParse({ campaignId: '1', to: [entry], cc: [entry], bcc: [entry] }).success;
    expect(withAddresses('Jane')).toBe(true);
    expect(withAddresses('x'.repeat(320))).toBe(true);
    expect(withAddresses('x'.repeat(321))).toBe(false);
    expect(withAddresses('  ')).toBe(false);
  });

  it('accepts a subject as long as the compose window does, and no longer', () => {
    const withSubject = (length: number) =>
      SaveDraftObj.safeParse({ campaignId: '1', subject: 'x'.repeat(length) }).success;
    expect(withSubject(MAX_EMAIL_SUBJECT_LENGTH)).toBe(true);
    expect(withSubject(MAX_EMAIL_SUBJECT_LENGTH + 1)).toBe(false);
  });
});
