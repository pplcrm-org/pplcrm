import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BaseRepository } from '../../../lib/base.repo';
import { BadRequestError } from '../../../errors/app-errors';
import {
  buildRawMime,
  draftNote,
  inlineImageType,
  newMessageId,
  parseRecipientField,
  saveLocalEmail,
} from './emails-api.route';

// Integration tests for the outbound-email persistence path.
//
// These run against the real local Postgres so they catch schema-level
// mistakes that mocked unit tests cannot: missing NOT NULL columns
// (createdby_id/updatedby_id) and inserts into columns that don't exist.
describe('saveLocalEmail (integration)', () => {
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  let tenantId: string;
  let userId: string;
  let campaignId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();

    await db.insertInto('tenants').values({ id: tenantId, name: 'Test Tenant' }).execute();

    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `sender-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'Sender',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // Emails are campaign-scoped (§15) — saveLocalEmail requires the context id.
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Test Campaign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    // Children first to respect FK constraints, then the email rows.
    const emailIds = (await db.selectFrom('emails').select('id').where('tenant_id', '=', tenantId).execute()).map(
      (r: any) => String(r.id),
    );

    if (emailIds.length > 0) {
      for (const table of ['email_recipients', 'email_attachments', 'email_headers', 'email_bodies']) {
        await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
      }
    }
    await db.deleteFrom('emails').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('email_attachments').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('files').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('persists email, body, headers, and recipients (to/cc/bcc) without attachments', async () => {
    const toList = ['to1@example.com', 'to2@example.com'];
    const ccList = ['cc@example.com'];
    const bccList = ['bcc@example.com'];

    const created = await saveLocalEmail(
      db,
      tenantId,
      campaignId,
      userId,
      'sender@example.com',
      'Test Sender',
      toList,
      ccList,
      bccList,
      'Hello subject',
      '<p>Hello body</p>',
      [],
      '<given-id@example.com>',
    );

    const emailId = String(created.id);
    expect(emailId).toBeTruthy();
    expect(created.folder_id).toBe('10'); // Outbox
    // The dedupe key holds `google:<id>` / `ms:<id>` once the provider has the message — never
    // a slice of the body, which used to be written here.
    expect(created.provider_message_id).toBeNull();

    // Body
    const body = await db
      .selectFrom('email_bodies')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email_id', '=', emailId)
      .executeTakeFirst();
    expect(body?.body_html).toBe('<p>Hello body</p>');

    // Headers
    const headers = await db
      .selectFrom('email_headers')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email_id', '=', emailId)
      .executeTakeFirst();
    expect(headers).toBeTruthy();
    // The Message-ID the caller put on the outgoing message, so the sync can match the Sent copy.
    expect((headers?.headers_json as { internetMessageId?: string } | undefined)?.internetMessageId).toBe(
      '<given-id@example.com>',
    );
    expect(headers?.raw_headers).toContain('Message-ID: <given-id@example.com>');

    // Recipients — this insert was previously missing NOT NULL
    // createdby_id/updatedby_id, which broke every send.
    const recipients = await db
      .selectFrom('email_recipients')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email_id', '=', emailId)
      .execute();
    expect(recipients).toHaveLength(toList.length + ccList.length + bccList.length);

    const byKind = (kind: string) =>
      recipients
        .filter((r: any) => r.kind === kind)
        .map((r: any) => r.email)
        .sort();
    expect(byKind('to')).toEqual([...toList].sort());
    expect(byKind('cc')).toEqual([...ccList].sort());
    expect(byKind('bcc')).toEqual([...bccList].sort());

    // Every recipient row must carry the audit columns.
    for (const r of recipients) {
      expect(String(r.createdby_id)).toBe(userId);
      expect(String(r.updatedby_id)).toBe(userId);
    }
  });

  it('persists attachments into files and email_attachments', async () => {
    const uploadedFiles = [
      {
        filename: 'doc.pdf',
        content_type: 'application/pdf',
        size_bytes: 1234,
        storage_key: `emails/attachments/${rand()}_doc.pdf`,
        sha256_hex: rand() + rand(),
        cid: null,
        is_inline: false,
      },
    ];

    const created = await saveLocalEmail(
      db,
      tenantId,
      campaignId,
      userId,
      'sender@example.com',
      'Test Sender',
      ['to@example.com'],
      [],
      [],
      'With attachment',
      '<p>See attached</p>',
      uploadedFiles,
    );

    const emailId = String(created.id);

    const attachments = await db
      .selectFrom('email_attachments')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email_id', '=', emailId)
      .execute();

    expect(attachments).toHaveLength(1);
    expect(attachments[0].filename).toBe('doc.pdf');
    expect(attachments[0].content_type).toBe('application/pdf');
    expect(String(attachments[0].createdby_id)).toBe(userId);
    expect(String(attachments[0].updatedby_id)).toBe(userId);

    // The underlying file row must have been created.
    const file = await db
      .selectFrom('files')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('storage_key', '=', uploadedFiles[0].storage_key)
      .executeTakeFirst();
    expect(file).toBeTruthy();
    expect(file?.sha256_hex).toBe(uploadedFiles[0].sha256_hex);

    // The attachment must be linked to that file so downloads can resolve it.
    expect(attachments[0].file_id).toBeTruthy();
    expect(String(attachments[0].file_id)).toBe(String(file?.id));
  });

  it('does not reuse a file that is not an email attachment', async () => {
    // The dedupe used to match any files row in the tenant with the same hash, which handed a
    // composed attachment part-ownership of an avatar or a newsletter image whenever the bytes
    // matched — and the email delete sweep then deleted it. Storing the bytes twice is cheaper.
    const sharedSha = rand() + rand();

    const avatarFile = await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'avatar.png',
        mime_type: 'image/png',
        size_bytes: 10,
        storage_key: `avatars/${tenantId}/${rand()}.png`,
        sha256_hex: sharedSha,
        uploaded_by: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    const created = await saveLocalEmail(
      db,
      tenantId,
      campaignId,
      userId,
      'sender@example.com',
      'Test Sender',
      ['to@example.com'],
      [],
      [],
      'Same bytes as the avatar',
      '<p>See attached</p>',
      [
        {
          filename: 'same.png',
          content_type: 'image/png',
          size_bytes: 10,
          storage_key: `emails/attachments/${rand()}_same.png`,
          sha256_hex: sharedSha,
          cid: null,
          is_inline: false,
        },
      ],
    );

    const attachments = await db
      .selectFrom('email_attachments')
      .select('file_id')
      .where('tenant_id', '=', tenantId)
      .where('email_id', '=', String(created.id))
      .execute();

    expect(attachments).toHaveLength(1);
    expect(String(attachments[0].file_id)).not.toBe(String(avatarFile.id));
  });
});

// Recipient lists arrive as JSON strings inside a multipart form and are the only
// user-supplied values in the send path that reach a mail header unencoded. A CR/LF
// there terminates the header and lets the remainder be read as new headers — e.g. a
// hidden `Bcc:` on mail sent through the tenant's own connected mailbox.
describe('parseRecipientField (MIME header injection guard)', () => {
  it('returns an empty list for a missing field', () => {
    expect(parseRecipientField(undefined, 'cc')).toEqual([]);
    expect(parseRecipientField('', 'cc')).toEqual([]);
  });

  it('parses and trims a well-formed list', () => {
    expect(parseRecipientField('[" a@example.com ","b@example.com"]', 'to')).toEqual([
      'a@example.com',
      'b@example.com',
    ]);
  });

  it('rejects malformed JSON as a 400 rather than throwing a raw SyntaxError', () => {
    expect(() => parseRecipientField('{not json', 'to')).toThrow(BadRequestError);
  });

  it('rejects a non-array payload (previously threw on .join)', () => {
    expect(() => parseRecipientField('"a@example.com"', 'to')).toThrow(BadRequestError);
    expect(() => parseRecipientField('{"0":"a@example.com"}', 'to')).toThrow(BadRequestError);
  });

  it('rejects a recipient carrying a CRLF header injection', () => {
    const payload = JSON.stringify(['victim@example.com\r\nBcc: attacker@evil.com']);
    expect(() => parseRecipientField(payload, 'to')).toThrow(BadRequestError);
  });

  it('rejects a bare newline injection', () => {
    expect(() => parseRecipientField(JSON.stringify(['a@example.com\nBcc: x@y.com']), 'bcc')).toThrow(BadRequestError);
  });

  it('caps the number of addresses', () => {
    const many = JSON.stringify(Array.from({ length: 101 }, (_, i) => `u${i}@example.com`));
    expect(() => parseRecipientField(many, 'to')).toThrow(BadRequestError);
  });
});

// Second line of defence: even if a caller hands buildRawMime unvalidated strings, a line
// break must never reach the assembled headers.
describe('buildRawMime (header safety)', () => {
  const base = {
    fromName: 'Amira Hassan',
    fromEmail: 'amira@example.com',
    to: ['voter@example.com'],
    cc: [],
    bcc: [],
    subject: 'Hello',
    html: '<p>hi</p>',
    attachments: [],
  };

  it('assembles a normal message', () => {
    const raw = buildRawMime(base).toString('utf-8');
    expect(raw).toContain('To: voter@example.com');
    expect(raw).toContain('From: "Amira Hassan" <amira@example.com>');
  });

  it('throws when a recipient contains a line break', () => {
    expect(() => buildRawMime({ ...base, to: ['a@b.com\r\nBcc: attacker@evil.com'] })).toThrow(BadRequestError);
    expect(() => buildRawMime({ ...base, cc: ['a@b.com\nX-Evil: 1'] })).toThrow(BadRequestError);
    expect(() => buildRawMime({ ...base, bcc: ['a@b.com\rX-Evil: 1'] })).toThrow(BadRequestError);
  });

  it('throws when the sender name or address contains a line break', () => {
    expect(() => buildRawMime({ ...base, fromName: 'Evil\r\nBcc: attacker@evil.com' })).toThrow(BadRequestError);
    expect(() => buildRawMime({ ...base, fromEmail: 'a@b.com>\r\nBcc: attacker@evil.com' })).toThrow(BadRequestError);
  });

  it('puts the given Message-ID on the message', () => {
    const raw = buildRawMime({ ...base, messageId: '<abc@example.com>' }).toString('utf-8');
    expect(raw).toContain('Message-ID: <abc@example.com>\r\n');
    expect(() => buildRawMime({ ...base, messageId: '<a@b.com>\r\nBcc: x@evil.com' })).toThrow(BadRequestError);
  });

  it('base64-encodes the subject, so a line break there cannot reach the headers', () => {
    const raw = buildRawMime({ ...base, subject: 'Hi\r\nBcc: attacker@evil.com' }).toString('utf-8');
    expect(raw).not.toContain('Bcc: attacker@evil.com');
    expect(raw).toContain('Subject: =?utf-8?B?');
  });
});

// inbox-edge-7: header text that is not ASCII has to be encoded, or mail programs may garble it.
describe('buildRawMime (accented names)', () => {
  const build = (fromName: string, filename: string): string[] =>
    buildRawMime({
      fromName,
      fromEmail: 'jose@example.com',
      to: ['voter@example.com'],
      cc: [],
      bcc: [],
      subject: 'Hello',
      html: '<p>hi</p>',
      attachments: [{ filename, content: Buffer.from('x'), contentType: 'application/pdf' }],
    })
      .toString('utf-8')
      .split('\r\n');
  const isAscii = (line: string) => /^[\x20-\x7e]*$/.test(line);
  /** The encoded words of the From header, which may continue on folded lines. */
  const fromWords = (lines: string[]): string[] => {
    const at = lines.findIndex((l) => l.startsWith('From: '));
    const folded = lines.slice(at + 1).findIndex((l) => !l.startsWith(' '));
    const header = lines.slice(at, at + 1 + folded).join('');
    expect(header).toMatch(/^From: =\?UTF-8\?B\?.* <jose@example\.com>$/); // unquoted: a quoted word is not decoded
    return header.match(/=\?UTF-8\?B\?[^?]*\?=/g) ?? [];
  };
  const decode = (words: string[]) => words.map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf-8'));

  it('encodes the sender name and the filename', () => {
    const lines = build('José Núñez', 'résumé (final).pdf');
    expect(lines.filter((l) => !isAscii(l))).toEqual([]);
    expect(decode(fromWords(lines))).toEqual(['José Núñez']);
    const disposition = lines.find((l) => l.startsWith('Content-Disposition:')) ?? '';
    const encoded = /filename\*=UTF-8''([^;]+)$/.exec(disposition)?.[1] ?? '';
    expect(decodeURIComponent(encoded)).toBe('résumé (final).pdf');
    expect(encoded).not.toMatch(/['()*]/);
  });

  it('splits a long name into words of at most 75 characters, never inside a character', () => {
    const name = 'Zoé 🙂 '.repeat(20).trim();
    const words = fromWords(build(name, 'a.pdf'));
    expect(words.length).toBeGreaterThan(1);
    for (const word of words) expect(word.length).toBeLessThanOrEqual(75);
    expect(decode(words).join('')).toBe(name);
  });

  it('adds no header line for a filename with a line break', () => {
    const lines = build('Amira', 'a.pdf"\r\nX-Evil: 1');
    expect(lines.some((l) => l.startsWith('X-Evil'))).toBe(false);
  });

  it('leaves plain names as they were, escaping quotes and backslashes', () => {
    const lines = build('A "B" \\ C', 'plan.pdf');
    expect(lines).toContain('From: "A \\"B\\" \\\\ C" <jose@example.com>');
    expect(lines).toContain('Content-Type: application/pdf; name="plan.pdf"');
    expect(lines).toContain('Content-Disposition: attachment; filename="plan.pdf"');
  });
});

describe('newMessageId', () => {
  it('uses the sender domain when it is a plain hostname', () => {
    expect(newMessageId('amira@Example.org')).toMatch(/^<[0-9a-f-]{36}@example\.org>$/);
  });

  it('falls back to a fixed domain for anything else', () => {
    expect(newMessageId('odd@[127.0.0.1]')).toMatch(/@pplcrm\.com>$/);
    expect(newMessageId('no-at-sign')).toMatch(/@pplcrm\.com>$/);
  });
});

// Inline (cid:) attachments render on our origin, so only raster images may be served inline.
describe('inlineImageType', () => {
  it('allows raster images, normalised', () => {
    expect(inlineImageType('image/png')).toBe('image/png');
    expect(inlineImageType('IMAGE/JPEG; name="a.jpg"')).toBe('image/jpeg');
  });

  it('refuses SVG, HTML and anything else', () => {
    expect(inlineImageType('image/svg+xml')).toBeNull();
    expect(inlineImageType('text/html')).toBeNull();
    expect(inlineImageType('application/javascript')).toBeNull();
    expect(inlineImageType('')).toBeNull();
    expect(inlineImageType(null)).toBeNull();
  });
});

describe('draftNote', () => {
  it('says nothing when no draft was saved', () => {
    expect(draftNote(null, true)).toBe('');
  });

  it('asks for attachments to be added again', () => {
    expect(draftNote('1', true)).toContain('add them again');
    expect(draftNote('1', false)).toBe(' The message was saved to Drafts.');
  });
});
