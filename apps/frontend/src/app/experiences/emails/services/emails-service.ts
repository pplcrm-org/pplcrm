import { Service, inject } from '@angular/core';
import { EmailStatus, jsend } from '../../../../../../../libs/common/src';

import { HasRow } from '../../../../../../../libs/common/src/lib/emails';
import type { MovableFolderId } from '../../../../../../../libs/common/src/lib/schemas/emails.schema';
import { EmailType } from '../../../../../../../libs/common/src/lib/models';
import { environment } from '../../../../environments/environment';
import { isTokenExpired } from '../../../services/api/access-token';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { TRPCService } from '../../../services/api/trpc-service';
import type { ComposePayload, DraftPayload } from '../ui/email-compose/email-compose';

/** The HTTP status a tRPC client error carries in `data.httpStatus`, or null. Codes are the
 *  reliable channel — production replaces most backend error MESSAGES with a generic string. */
function errorHttpStatus(e: unknown): number | null {
  if (typeof e !== 'object' || e === null) return null;
  const data = (e as Record<string, unknown>)['data'];
  if (typeof data !== 'object' || data === null) return null;
  const status = (data as Record<string, unknown>)['httpStatus'];
  return typeof status === 'number' ? status : null;
}

const HTTP_UNAUTHORIZED = 401;
const HTTP_PAYLOAD_TOO_LARGE = 413;

/** Says why a send failed when the response is not one the route wrote (a proxy's 413 or 502 page). */
function sendFailureMessage(status: number): string {
  if (status === HTTP_PAYLOAD_TOO_LARGE) {
    return 'The email was not sent: its attachments are too large. Remove some attachments and try again.';
  }
  if (status === HTTP_UNAUTHORIZED) return 'The email was not sent because your session has ended. Sign in again.';
  if (status >= 500) return 'The email was not sent because the server did not respond properly. Please try again.';
  return `The email was not sent (error ${status}). Please try again.`;
}

function parseJsonOrNull(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** The error text in a REST error body such as `{ error: 'Unauthorized' }`, or null. */
function restErrorText(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const error = (body as Record<string, unknown>)['error'];
  return typeof error === 'string' && error ? error : null;
}

/**
 * The sent email, or an error with a message the user can read. The body is read as text first,
 * because a proxy in front of the server answers a 413 or 502 with an HTML page, and parsing that
 * as JSON failed with "Unexpected token <".
 */
export async function readSendResponse(res: Response): Promise<EmailType> {
  const text = await res.text();
  const body = parseJsonOrNull(text);
  if (jsend.isSuccess<EmailType>(body)) return body.data;
  if (jsend.isError(body)) {
    // A refused or unconfirmed send keeps its text in a draft; the route names it in data.draftId.
    const draftId = draftIdIn(body.data);
    const error = new Error(body.message || sendFailureMessage(res.status));
    // A plain Error (not a subclass), so getUserErrorMessage shows the route's message.
    throw draftId ? Object.assign(error, { draftId }) : error;
  }
  if (jsend.isFail(body)) return jsend.unwrap<EmailType>(body);
  throw new Error(res.ok ? sendFailureMessage(res.status) : (restErrorText(body) ?? sendFailureMessage(res.status)));
}

function draftIdIn(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const id = (data as Record<string, unknown>)['draftId'];
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
}

/** The draft that holds the text of a send that failed, when the send route saved one; else null. */
export function draftIdOfSendError(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  return draftIdIn(error);
}

/** A connected mailbox whose provider refuses the stored permission. */
export interface DisconnectedMailbox {
  provider: 'Google' | 'Microsoft';
  address: string | null;
}

@Service()
export class EmailsService extends TRPCService<'emails' | 'email_list'> {
  private readonly campaignContext = inject(CampaignContextService);

  /**
   * Campaigns §15 — the Inbox is per-campaign: connections, synced mail and
   * drafts all belong to the active context. Every backend inbox endpoint
   * requires it, so resolve it (ensuring context is loaded) before each call.
   */
  private async campaignId(): Promise<string> {
    await this.campaignContext.ensureLoaded();
    const id = this.campaignContext.activeCampaignId();
    if (!id) throw new Error('No active campaign selected');
    return id;
  }
  /**
   * Open Inbox conversations assigned to the current user — feeds the sidebar Inbox badge.
   *
   * Opts out of the global error message: this is a background badge count that runs on app
   * load, not something the user asked for, so a failure (including the server's plan refusal on
   * a workspace without the shared inbox) must not be reported to them. The promise still
   * rejects, and the caller leaves the badge empty. A dead session still signs the user out —
   * `skipErrorHandler` suppresses the message, not that.
   */
  public async countAssignedOpen(): Promise<number> {
    const campaignId = await this.campaignId();
    return this.api.emails.countAssignedOpen.query({ campaignId }, { context: { skipErrorHandler: true } });
  }

  public addComment(id: string, author_id: string, comment: string) {
    return this.api.emails.addComment.mutate({ id, author_id, comment });
  }

  public assign(id: string, user_id: string | null, assigned_to_name?: string | null) {
    return this.api.emails.assign.mutate({ id, user_id, assigned_to_name: assigned_to_name ?? undefined });
  }

  public delete(id: string) {
    return this.api.emails.delete.mutate(id, { context: { skipErrorHandler: true } });
  }

  public deleteComment(email_id: string, comment_id: string) {
    return this.api.emails.deleteComment.mutate({ email_id, comment_id });
  }

  public deleteDraft(id: string) {
    return this.api.emails.deleteDraft.mutate({ id });
  }

  public deleteMany(ids: string[]) {
    return this.api.emails.deleteMany.mutate(ids);
  }

  public getAllAttachments(id: string, options?: { includeInline: boolean }) {
    return this.api.emails.getAllAttachments.query({ email_id: id, options });
  }

  public getAttachmentsByEmailId(id: string) {
    return this.api.emails.getAttachmentsByEmailId.query(id);
  }

  public getDraft(id: string) {
    return this.api.emails.getDraft.query(id);
  }

  public getEmailBody(id: string) {
    return this.api.emails.getEmailBody.query(id);
  }

  public getEmailHeader(id: string) {
    return this.api.emails.getEmailHeader.query(id);
  }

  public getEmailWithHeaders(id: string) {
    return this.api.emails.getEmailWithHeaders.query(id);
  }

  /** The senders whose remote images this user always wants to see. Runs unasked, so a failure is not reported. */
  public getImageSenders(): Promise<string[]> {
    return this.api.emails.getImageSenders.query(undefined, { context: { skipErrorHandler: true } });
  }

  public setAlwaysShowImages(id: string, show: boolean) {
    return this.api.emails.setAlwaysShowImages.mutate({ id, show }, { context: { skipErrorHandler: true } });
  }

  public getActivities(emailId: string) {
    return this.api.emails.getActivities.query(emailId);
  }

  public async getEmails(folderId: string, limit?: number, offset?: number, sort?: 'newest' | 'oldest') {
    const campaignId = await this.campaignId();
    return this.api.emails.getEmails.query({ campaignId, folderId, limit, offset, sort });
  }

  public getFolders() {
    return this.api.emails.getFolders.query();
  }

  public async getFoldersWithCounts() {
    const campaignId = await this.campaignId();
    return this.api.emails.getFoldersWithCounts.query({ campaignId });
  }

  public hasAttachment(id: string) {
    return this.api.emails.hasAttachment.query(id);
  }

  public async hasAttachmentByEmailIds(ids: string[]): Promise<Partial<Record<string, boolean>>> {
    const rows: HasRow[] = await this.api.emails.hasAttachmentByEmailIds.query(ids);
    const map: Record<string, boolean> = {};
    for (const r of rows) map[String(r.email_id)] = !!r.has;
    return map;
  }

  public restoreFromTrash(ids: string[]): Promise<number> {
    return this.api.emails.restoreFromTrash.mutate(ids);
  }

  public moveToFolder(id: string, folderId: MovableFolderId) {
    return this.api.emails.moveToFolder.mutate({ id, folderId });
  }

  public async saveDraft(input: DraftPayload) {
    const campaignId = await this.campaignId();
    return this.api.emails.saveDraft.mutate({ ...input, campaignId });
  }

  /**
   * Sends an email through the REST route (it carries file uploads, which tRPC does not). That
   * route sits outside the tRPC client, so it does not get the client's token renewal on its own:
   * an expired token is renewed first, and a 401 is renewed and retried once, the way the tRPC
   * link does it. Retrying is safe: the route checks the token before it does anything else.
   */
  public async sendEmail(input: ComposePayload): Promise<EmailType> {
    const campaignId = await this.campaignId();
    const fd = new FormData();
    fd.set('campaignId', campaignId);
    fd.set('to', JSON.stringify(input.to));
    fd.set('cc', JSON.stringify(input.cc));
    fd.set('bcc', JSON.stringify(input.bcc));
    fd.set('subject', input.subject);
    fd.set('html', input.html);
    // The composer's draft: a send that fails or is not confirmed updates it instead of adding another.
    if (input.draftId) fd.set('draftId', input.draftId);
    // A reply names the email it answers, so the provider keeps it in that conversation.
    if (input.inReplyToEmailId) {
      fd.set('inReplyToEmailId', input.inReplyToEmailId);
      if (input.replyAll) fd.set('replyAll', 'true');
    } else if (input.forwardOfEmailId) {
      // A forward names the email it forwards, so the original is marked forwarded.
      fd.set('forwardOfEmailId', input.forwardOfEmailId);
    }
    input.attachments.forEach((f) => fd.append('attachments', f, f.name));

    let token = this.tokenService.getAuthToken();
    if (token && isTokenExpired(token)) token = await this.renewAuthToken();

    let res = await this.postSend(fd, token);
    if (res.status === HTTP_UNAUTHORIZED) {
      const renewed = await this.renewAuthToken();
      if (renewed && renewed !== token) res = await this.postSend(fd, renewed);
    }
    return readSendResponse(res);
  }

  private postSend(body: FormData, token: string | null): Promise<Response> {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    return fetch(`${environment.apiUrl}/api/emails/send`, { method: 'POST', body, headers });
  }

  /**
   * Gets a current access token by making a small authenticated tRPC call: the client's refresh
   * link renews an expired or rotated token on the way, and signs the user out only when the
   * session itself is gone. Returns the token held afterwards.
   */
  private async renewAuthToken(): Promise<string | null> {
    try {
      await this.api.emails.getFolders.query(undefined, { context: { skipErrorHandler: true } });
    } catch {
      // The call itself does not matter, only the token it leaves behind.
    }
    return this.tokenService.getAuthToken();
  }

  public setFavourite(id: string, favourite: boolean) {
    return this.api.emails.setFavourite.mutate({ id, favourite });
  }

  public setStatus(id: string, status: EmailStatus) {
    return this.api.emails.setStatus.mutate({ id, status });
  }

  public setEmailReadStatus(id: string, isRead: boolean) {
    return this.api.emails.setEmailReadStatus.mutate({ id, isRead });
  }

  /**
   * Run a manual sync for every connected provider. Per-provider failures are RETURNED, not
   * swallowed: this method used to catch them into console.error and return a success-shaped
   * value, so a user whose only mailbox failed to sync was shown "Inbox synced. No new emails".
   * `needsReconnect` is true when a failure was the backend's 412 (nothing connected / token
   * refresh failed) — the caller offers the Settings page instead of a retry.
   */
  public async syncEmails(): Promise<{ inserted: number; failedProviders: string[]; needsReconnect: boolean }> {
    const campaignId = await this.campaignId();
    let inserted = 0;
    let msConnected = false;
    let googleConnected = false;
    const failedProviders: string[] = [];
    let needsReconnect = false;

    // Check MS connection status
    try {
      const msStatus = await this.api.msSync.getConnectionStatus.query({ campaignId });
      if (msStatus?.connected) {
        msConnected = true;
        const msResult = await (
          this.api.msSync.syncNow.mutate as unknown as (input: any, opts?: any) => Promise<{ inserted: number }>
        )({ campaignId }, { context: { skipErrorHandler: true } });
        inserted += msResult.inserted;
      }
    } catch (e) {
      console.error('MS sync failed:', e);
      // A failed status probe leaves msConnected false — same as "not connected" before.
      if (msConnected) {
        failedProviders.push('Microsoft');
        if (errorHttpStatus(e) === 412) needsReconnect = true;
      }
    }

    // Check Google connection status
    try {
      const googleStatus = await this.api.googleSync.getConnectionStatus.query({ campaignId });
      if (googleStatus?.connected) {
        googleConnected = true;
        const googleResult = await (
          this.api.googleSync.syncNow.mutate as unknown as (input: any, opts?: any) => Promise<{ inserted: number }>
        )({ campaignId }, { context: { skipErrorHandler: true } });
        inserted += googleResult.inserted;
      }
    } catch (e) {
      console.error('Google sync failed:', e);
      if (googleConnected) {
        failedProviders.push('Google');
        if (errorHttpStatus(e) === 412) needsReconnect = true;
      }
    }

    if (!msConnected && !googleConnected) {
      throw new Error('No email accounts connected');
    }

    return { inserted, failedProviders, needsReconnect };
  }

  public async getConnectionStatus() {
    const campaignId = await this.campaignId();
    return this.api.msSync.getConnectionStatus.query({ campaignId });
  }

  /**
   * The campaign's mailboxes that have stopped syncing until somebody connects them again.
   * A background check: a status that cannot be read counts as working and shows no error.
   */
  public async getDisconnectedMailboxes(campaignId: string): Promise<DisconnectedMailbox[]> {
    const options = { context: { skipErrorHandler: true } };
    const [google, ms] = await Promise.allSettled([
      this.api.googleSync.getConnectionStatus.query({ campaignId }, options),
      this.api.msSync.getConnectionStatus.query({ campaignId }, options),
    ]);
    const mailboxes: DisconnectedMailbox[] = [];
    if (google.status === 'fulfilled' && google.value.connected && google.value.needsReconnect) {
      mailboxes.push({ provider: 'Google', address: google.value.googleEmail });
    }
    if (ms.status === 'fulfilled' && ms.value.connected && ms.value.needsReconnect) {
      mailboxes.push({ provider: 'Microsoft', address: ms.value.msEmail });
    }
    return mailboxes;
  }

  /**
   * The addresses of the campaign's connected mailboxes. A reply to everyone leaves them out, so
   * the campaign does not send a copy to itself. A status that cannot be read gives no address.
   */
  public async getConnectedMailboxAddresses(): Promise<string[]> {
    const campaignId = await this.campaignId();
    const options = { context: { skipErrorHandler: true } };
    const [google, ms] = await Promise.allSettled([
      this.api.googleSync.getConnectionStatus.query({ campaignId }, options),
      this.api.msSync.getConnectionStatus.query({ campaignId }, options),
    ]);
    const addresses: string[] = [];
    if (google.status === 'fulfilled' && google.value.connected && google.value.googleEmail) {
      addresses.push(google.value.googleEmail);
    }
    if (ms.status === 'fulfilled' && ms.value.connected && ms.value.msEmail) addresses.push(ms.value.msEmail);
    return addresses;
  }

  public async isAnySyncing(): Promise<boolean> {
    const campaignId = await this.campaignId();
    let isSyncing = false;
    try {
      const msStatus = await this.api.msSync.getConnectionStatus.query({ campaignId });
      if (msStatus?.syncing) isSyncing = true;
    } catch (_e) {
      // ignore
    }
    try {
      const googleStatus = await this.api.googleSync.getConnectionStatus.query({ campaignId });
      if (googleStatus?.syncing) isSyncing = true;
    } catch (_e) {
      // ignore
    }
    return isSyncing;
  }
}
