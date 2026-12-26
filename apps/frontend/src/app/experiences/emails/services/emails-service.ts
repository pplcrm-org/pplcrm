import { Service, inject } from '@angular/core';
import { EmailStatus, jsend } from '../../../../../../../libs/common/src';

import { HasRow, outboundProvider } from '../../../../../../../libs/common/src/lib/emails';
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
  if (status >= 500) return 'The email was not sent because the server did not respond properly. Try again.';
  return `The email was not sent (error ${status}). Try again.`;
}

/** The same for a draft that could not be saved. */
function draftFailureMessage(status: number): string {
  if (status === HTTP_PAYLOAD_TOO_LARGE) {
    return 'The draft was not saved: the message is too large. Remove some pictures and try again.';
  }
  if (status === HTTP_UNAUTHORIZED) return 'The draft was not saved because your session has ended. Sign in again.';
  if (status >= 500) return 'The draft was not saved because the server did not respond properly. Try again.';
  return `The draft was not saved (error ${status}). Try again.`;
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
  throw new Error(refusalText(body) ?? sendFailureMessage(res.status));
}

/** The saved draft's id, or a plain Error with a message the user can read (see readSendResponse). */
async function readDraftResponse(res: Response): Promise<{ id: string }> {
  const body = parseJsonOrNull(await res.text());
  if (jsend.isSuccess<{ id: string }>(body)) return body.data;
  if (jsend.isError(body) && body.message) throw new Error(body.message);
  throw new Error(refusalText(body) ?? draftFailureMessage(res.status));
}

/** The reason in an answer that refuses the request, or null when it holds none. */
function refusalText(body: unknown): string | null {
  if (!jsend.isFail(body)) return restErrorText(body);
  const reason = body.data['message'];
  return typeof reason === 'string' && reason ? reason : null;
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

/** Where the sync of one connected mailbox stands. */
export interface MailboxSyncState {
  provider: DisconnectedMailbox['provider'];
  syncing: boolean;
  /** The last sync failed, and none has succeeded since. */
  failed: boolean;
  needsReconnect: boolean;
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
    if (!id) throw new Error('Choose a campaign first.');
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

  /** People whose name or address begins with `text`. A failure is not reported: it is a help only. */
  public suggestRecipients(text: string): Promise<{ email: string; name: string }[]> {
    return this.api.emails.suggestRecipients.query({ text }, { context: { skipErrorHandler: true } });
  }

  public addComment(id: string, author_id: string, comment: string) {
    return this.api.emails.addComment.mutate({ id, author_id, comment });
  }

  public assign(id: string, user_id: string | null, assigned_to_name?: string | null) {
    return this.api.emails.assign.mutate({ id, user_id, assigned_to_name: assigned_to_name ?? undefined });
  }

  /** Moves an email to Trash. With `permanent`, an email that is in Trash is deleted for good. */
  public delete(id: string, permanent: boolean) {
    return this.api.emails.delete.mutate(permanent ? { id, permanent } : id, { context: { skipErrorHandler: true } });
  }

  public deleteComment(email_id: string, comment_id: string) {
    return this.api.emails.deleteComment.mutate({ email_id, comment_id });
  }

  public deleteDraft(id: string) {
    return this.api.emails.deleteDraft.mutate({ id });
  }

  /** Gives emails to one person, or to nobody. Answers with the ids that changed. */
  public assignMany(ids: string[], user_id: string | null): Promise<string[]> {
    return this.api.emails.assignMany.mutate({ ids, user_id }, { context: { skipErrorHandler: true } });
  }

  /** Moves emails to Trash. With `permanent`, those that are in Trash are deleted for good. */
  public deleteMany(ids: string[], permanent = false) {
    return this.api.emails.deleteMany.mutate({ ids, permanent }, { context: { skipErrorHandler: true } });
  }

  public getAllAttachments(id: string, options?: { includeInline: boolean }) {
    return this.api.emails.getAllAttachments.query({ email_id: id, options });
  }

  public getAttachmentsByEmailId(id: string) {
    return this.api.emails.getAttachmentsByEmailId.query(id);
  }

  /** The compose window shows a failure itself, with Try again. */
  public getDraft(id: string) {
    return this.api.emails.getDraft.query(id, { context: { skipErrorHandler: true } });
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
    return this.api.emails.restoreFromTrash.mutate(ids, { context: { skipErrorHandler: true } });
  }

  public moveToFolder(id: string, folderId: MovableFolderId) {
    return this.api.emails.moveToFolder.mutate({ id, folderId });
  }

  /** Saves through a REST route: pasted pictures are part of the HTML, and tRPC bodies are limited to 1 MiB. */
  public async saveDraft(input: DraftPayload): Promise<{ id: string }> {
    const fd = new FormData();
    fd.set('campaignId', input.campaignId ?? (await this.campaignId()));
    if (input.id) fd.set('id', input.id);
    fd.set('to', JSON.stringify(input.to));
    fd.set('cc', JSON.stringify(input.cc));
    fd.set('bcc', JSON.stringify(input.bcc));
    fd.set('subject', input.subject);
    fd.set('html', input.html);
    // Null clears the answered email; left out, the draft keeps the one it has.
    if (input.answering !== undefined) fd.set('answering', JSON.stringify(input.answering));
    return readDraftResponse(await this.postForm('drafts', fd));
  }

  /** Sends an email through the REST route (it carries file uploads, which tRPC does not). */
  public async sendEmail(input: ComposePayload): Promise<EmailType> {
    const campaignId = input.campaignId ?? (await this.campaignId());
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
    return readSendResponse(await this.postForm('send', fd));
  }

  /**
   * Posts a form to one of the inbox's REST routes. They sit outside the tRPC client, so they do
   * not get the client's token renewal on their own: an expired token is renewed first, and a 401 is
   * renewed and retried once, the way the tRPC link does it. Retrying is safe: the routes check the
   * token before they do anything else.
   */
  private async postForm(route: 'send' | 'drafts', body: FormData): Promise<Response> {
    const post = (token: string | null): Promise<Response> => {
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      return fetch(`${environment.apiUrl}/api/emails/${route}`, { method: 'POST', body, headers });
    };
    let token = this.tokenService.getAuthToken();
    if (token && isTokenExpired(token)) token = await this.renewAuthToken();

    const res = await post(token);
    if (res.status !== HTTP_UNAUTHORIZED) return res;
    const renewed = await this.renewAuthToken();
    return renewed && renewed !== token ? post(renewed) : res;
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

  /** Answers with the ids that changed. */
  public setStatusMany(ids: string[], status: EmailStatus): Promise<string[]> {
    return this.api.emails.setStatusMany.mutate({ ids, status }, { context: { skipErrorHandler: true } });
  }

  public setEmailReadStatus(id: string, isRead: boolean) {
    return this.api.emails.setEmailReadStatus.mutate({ id, isRead });
  }

  /**
   * Start a manual sync for every connected provider. The server only queues it, so how it went
   * comes from {@link getMailboxSyncStates}. Per-provider failures are RETURNED, not
   * swallowed: this method used to catch them into console.error and return a success-shaped
   * value, so a user whose only mailbox failed to sync was shown "Inbox synced. No new emails".
   * `needsReconnect` is true when a failure was the backend's 412 (nothing connected / token
   * refresh failed) — the caller offers the Settings page instead of a retry.
   */
  public async syncEmails(): Promise<{ failedProviders: string[]; needsReconnect: boolean }> {
    const campaignId = await this.campaignId();
    let msConnected = false;
    let googleConnected = false;
    const failedProviders: string[] = [];
    let needsReconnect = false;

    // Check MS connection status
    try {
      const msStatus = await this.api.msSync.getConnectionStatus.query({ campaignId });
      if (msStatus?.connected) {
        msConnected = true;
        await (this.api.msSync.syncNow.mutate as unknown as (input: any, opts?: any) => Promise<{ inserted: number }>)(
          { campaignId },
          { context: { skipErrorHandler: true } },
        );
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
        await (
          this.api.googleSync.syncNow.mutate as unknown as (input: any, opts?: any) => Promise<{ inserted: number }>
        )({ campaignId }, { context: { skipErrorHandler: true } });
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

    return { failedProviders, needsReconnect };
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
   * The addresses of the connected mailboxes of a campaign, the selected one unless named. A reply
   * to everyone leaves them out, so the campaign does not send a copy to itself. A status that
   * cannot be read gives no address.
   */
  public async getConnectedMailboxAddresses(ofCampaign?: string): Promise<string[]> {
    const campaignId = ofCampaign ?? (await this.campaignId());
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

  /**
   * The address of the mailbox that a campaign's email leaves through; null when the campaign has no
   * connected mailbox. `userEmail` is the address of the person who sends. Rejects, without an
   * app-wide message, when a status cannot be read.
   */
  public async getSendingMailbox(campaignId: string, userEmail: string | null): Promise<string | null> {
    const options = { context: { skipErrorHandler: true } };
    const [google, ms] = await Promise.all([
      this.api.googleSync.getConnectionStatus.query({ campaignId }, options),
      this.api.msSync.getConnectionStatus.query({ campaignId }, options),
    ]);
    if (!google.connected && !ms.connected) return null;
    const provider = outboundProvider({
      google: google.connected,
      ms: ms.connected,
      googleEmail: google.googleEmail,
      userEmail,
    });
    return provider === 'google' ? google.googleEmail : ms.msEmail;
  }

  /** The sync state of each connected mailbox, or null when a status could not be read. */
  public async getMailboxSyncStates(): Promise<MailboxSyncState[] | null> {
    const campaignId = await this.campaignId();
    const options = { context: { skipErrorHandler: true } };
    try {
      const [google, ms] = await Promise.all([
        this.api.googleSync.getConnectionStatus.query({ campaignId }, options),
        this.api.msSync.getConnectionStatus.query({ campaignId }, options),
      ]);
      return [
        { provider: 'Google' as const, status: google },
        { provider: 'Microsoft' as const, status: ms },
      ]
        .filter(({ status }) => status.connected)
        .map(({ provider, status }) => ({
          provider,
          syncing: status.syncing,
          failed: !!status.lastSyncError,
          needsReconnect: status.needsReconnect,
        }));
    } catch {
      return null;
    }
  }
}
