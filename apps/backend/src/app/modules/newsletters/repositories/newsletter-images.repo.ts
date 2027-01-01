import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import { fileOpenableBy, type FileReader } from '../../../lib/file-access';
import { runAcrossTenants } from '../../../lib/tenant-context';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { NewsletterImageType } from '../../../../../../../libs/common/src/lib/newsletter-images';

/** What the public route needs to serve one image. */
export interface ResolvedNewsletterImage {
  tenant_id: string;
  file_id: string;
  content_type: string;
}

/** An image row together with the file it serves. */
export interface NewsletterImageWithFile {
  public_id: string;
  content_type: string;
}

/** An image the nightly sweep may remove, if nothing refers to it. */
export interface SweepCandidate {
  id: string;
  public_id: string;
  file_id: string;
}

/**
 * `newsletter_images`: uploaded files that may be served publicly as newsletter images (see the
 * migration 2026-12-20-newsletter-images.ts), plus the reads on `files`, `newsletters`,
 * `newsletter_templates` and `workflow_steps` that the upload and the sweep need.
 */
export class NewsletterImagesRepo extends BaseRepository<'newsletter_images'> {
  constructor() {
    super('newsletter_images');
  }

  /**
   * Resolve a public id to its image. The bearer-credential lookup for the public route.
   *
   * NOTE: intentionally NOT tenant-scoped — the public id IS what resolves the tenant, because the
   * route is reached from a recipient's mail program with no sign-in. It is safe because
   * `public_id` is globally unique (uq_newsletter_images_public_id), carries 128 random bits, the
   * route is rate-limited, and this returns `tenant_id` so every later read is scoped by it. It
   * can only return a row of this table, so no other file is reachable by it.
   */
  public async resolveByPublicId(publicId: string): Promise<ResolvedNewsletterImage | null> {
    const row = await runAcrossTenants(() =>
      this.getSelect()
        .select(['tenant_id', 'file_id', 'content_type'])
        .where('public_id', '=', publicId)
        .executeTakeFirst(),
    );
    return row
      ? { tenant_id: String(row.tenant_id), file_id: String(row.file_id), content_type: row.content_type }
      : null;
  }

  /**
   * A file row and its blob key, if this caller may open the file. `reader` is null only for the public
   * image route, which has no caller and names a file by an image row, never by an id from a request.
   */
  public async findFile(input: {
    tenant_id: string;
    file_id: string;
    reader: FileReader | null;
  }): Promise<{ id: string; filename: string; storage_key: string; size_bytes: string | null } | undefined> {
    const { reader } = input;
    return this.db
      .selectFrom('files')
      .select(['id', 'filename', 'storage_key', 'size_bytes'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.file_id)
      .$if(reader !== null, (qb) => (reader ? qb.where((eb) => fileOpenableBy(eb, reader)) : qb))
      .executeTakeFirst();
  }

  /** Whether this caller may work on a newsletter (the optional upload context). */
  public async newsletterExists(input: {
    tenant_id: string;
    newsletter_id: string;
    campaign_pin: string | null;
  }): Promise<boolean> {
    const pin = input.campaign_pin;
    const row = await this.db
      .selectFrom('newsletters')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.newsletter_id)
      .$if(pin !== null, (qb) => qb.where('campaign_id', '=', pin))
      .executeTakeFirst();
    return row != null;
  }

  /**
   * The existing image row for a file, if any. Uploads are sha256-deduplicated, so uploading the
   * same picture twice returns the same file row; reusing its image row avoids a second address.
   */
  public async findByFileId(input: {
    tenant_id: string;
    file_id: string;
  }): Promise<NewsletterImageWithFile | undefined> {
    return this.getSelect()
      .select(['public_id', 'content_type'])
      .where('tenant_id', '=', input.tenant_id)
      .where('file_id', '=', input.file_id)
      .orderBy('id')
      .limit(1)
      .executeTakeFirst();
  }

  public async insertImage(row: {
    tenant_id: string;
    public_id: string;
    file_id: string;
    content_type: NewsletterImageType;
    size_bytes: number;
    newsletter_id: string | null;
    createdby_id: string;
  }): Promise<NewsletterImageWithFile> {
    return this.getInsert().values(row).returning(['public_id', 'content_type']).executeTakeFirstOrThrow();
  }

  /**
   * Workspaces holding an image the sweep might remove: never sent, and older than the cutoff.
   *
   * NOTE: cross-tenant on purpose — scheduled platform maintenance with no caller, like the other
   * sweeps. It selects tenant ids and nothing else; every later query is scoped to one of them.
   */
  public async tenantsWithSweepCandidates(cutoff: Date): Promise<string[]> {
    const rows = await runAcrossTenants(() =>
      sql<{ tenant_id: string }>`
        SELECT DISTINCT tenant_id FROM newsletter_images
        WHERE first_sent_at IS NULL AND created_at < ${cutoff}
      `.execute(this.db),
    );
    return rows.rows.map((row) => String(row.tenant_id));
  }

  /** One workspace's never-sent images older than the cutoff. */
  public async sweepCandidates(input: { tenant_id: string; cutoff: Date }): Promise<SweepCandidate[]> {
    const rows = await this.getSelect()
      .select(['id', 'public_id', 'file_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('first_sent_at', 'is', null)
      .where('created_at', '<', input.cutoff)
      .execute();
    return rows.map((row) => ({ id: String(row.id), public_id: row.public_id, file_id: String(row.file_id) }));
  }

  /**
   * Whether any saved content in the workspace contains this image's address: a newsletter (any
   * status), a saved template, an automation email step, or the picture of its one-page website.
   */
  public async isUsedInContent(input: { tenant_id: string; public_id: string }): Promise<boolean> {
    // The public id is base64url (no LIKE wildcards: `_` is escaped below), so a substring match on
    // the id is exact enough — 22 random characters do not occur by chance.
    const pattern = `%${input.public_id.replace(/_/g, '\\_')}%`;
    const inNewsletter = await this.db
      .selectFrom('newsletters')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('html_content', 'like', pattern)
      .limit(1)
      .executeTakeFirst();
    if (inNewsletter) return true;
    const inTemplate = await this.db
      .selectFrom('newsletter_templates')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('html_content', 'like', pattern)
      .limit(1)
      .executeTakeFirst();
    if (inTemplate) return true;
    const inStep = await this.db
      .selectFrom('workflow_steps')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('html_content', 'like', pattern)
      .limit(1)
      .executeTakeFirst();
    if (inStep) return true;
    // A website is never "sent", so its picture would otherwise go 30 days after the upload.
    const onSite = await this.db
      .selectFrom('sites')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where(sql<string>`content->>'photo_url'`, 'like', pattern)
      .limit(1)
      .executeTakeFirst();
    return onSite != null;
  }

  /**
   * Delete one image row, but only if it is still unsent. Returns whether a row was deleted. The
   * `first_sent_at IS NULL` condition closes the race with a send that marks it in the meantime.
   */
  public async deleteUnsent(input: { tenant_id: string; id: string }, trx?: Transaction<Models>): Promise<boolean> {
    const result = await this.getDelete(trx)
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where('first_sent_at', 'is', null)
      .executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }
}
