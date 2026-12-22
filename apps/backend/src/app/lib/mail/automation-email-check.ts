import { createHash } from 'node:crypto';

import type { Kysely, Transaction } from 'kysely';

import {
  PREFLIGHT_BLOCK,
  computeScore,
  lintNewsletterContent,
  preflightBand,
  preflightHashInput,
  type PreflightFinding,
} from '@common';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';

/**
 * The parts of the deliverability check that need no outside service: reading an earlier result
 * and applying the built-in content rules. In lib because both the newsletters module (which
 * makes the full check, with the AI review) and the workflows module use them.
 */

type Db = Kysely<Models> | Transaction<Models>;

/** One "Send email" step of an automation, as stored (before the contact's name is filled in). */
export interface AutomationEmailContent {
  subject: string | null;
  html_content: string | null;
  plain_text_content: string | null;
}

/** How many of the costliest findings a refused automation email names. */
const BLOCK_REASONS_QUOTED = 2;

export function contentHashOf(subject: string, html: string, plainText: string | null | undefined): string {
  return createHash('sha256')
    .update(preflightHashInput(subject, html, plainText))
    .digest('hex');
}

/** The key one stored automation email's check is cached under. */
export function automationEmailHash(email: AutomationEmailContent): string {
  return contentHashOf(email.subject ?? '', email.html_content ?? '', email.plain_text_content);
}

/** An email step with no body is refused by the send step itself, with its own message. */
export function hasEmailContent(email: AutomationEmailContent): boolean {
  return Boolean(email.html_content?.trim() || email.plain_text_content?.trim());
}

function isFinding(value: unknown): value is PreflightFinding {
  return (
    typeof value === 'object' &&
    value !== null &&
    'message' in value &&
    typeof value.message === 'string' &&
    'hint' in value &&
    typeof value.hint === 'string' &&
    'deduction' in value &&
    typeof value.deduction === 'number'
  );
}

/** The automation editor has no score panel, so the message itself says what to fix. */
export function blockedEmailMessage(email: AutomationEmailContent, score: number, findings: unknown): string {
  const list: unknown[] = Array.isArray(findings) ? findings : [];
  const reasons = list
    .filter(isFinding)
    .sort((a, b) => b.deduction - a.deduction)
    .slice(0, BLOCK_REASONS_QUOTED)
    .map((f) => `${f.message} ${f.hint}`)
    .join(' ');
  const name = email.subject ? `The email "${email.subject}"` : 'This email';
  return `${name} has a deliverability score of ${score}. Emails that score below ${PREFLIGHT_BLOCK} are not sent.${reasons ? ` ${reasons}` : ''}`;
}

/** An earlier check of exactly this content, if there is one. */
export async function cachedEmailCheck(
  db: Db,
  tenantId: string,
  email: AutomationEmailContent,
): Promise<{ score: number; band: string; findings: unknown } | undefined> {
  return db
    .selectFrom('newsletter_content_checks')
    .select(['score', 'band', 'findings'])
    .where('tenant_id', '=', tenantId)
    .where('content_hash', '=', automationEmailHash(email))
    .executeTakeFirst();
}

/**
 * Why a "Send email" step must not be used in an automation that is on, or null when it may be.
 * For saving and turning on an automation. It uses an earlier
 * full check of the same content when there is one, and otherwise only the built-in content
 * rules: saving must stay fast, and must not make an unlimited number of paid AI calls. The
 * full check happens when the step is first due.
 */
export async function automationEmailProblemQuick(
  db: Db,
  tenantId: string,
  email: AutomationEmailContent,
): Promise<string | null> {
  if (!hasEmailContent(email)) return null;
  const cached = await cachedEmailCheck(db, tenantId, email);
  if (cached) return cached.band === 'blocked' ? blockedEmailMessage(email, cached.score, cached.findings) : null;
  const findings = lintNewsletterContent({
    subject: email.subject ?? '',
    html: email.html_content ?? '',
    plainText: email.plain_text_content ?? undefined,
  });
  const score = computeScore(findings);
  return preflightBand(score) === 'blocked' ? blockedEmailMessage(email, score, findings) : null;
}
