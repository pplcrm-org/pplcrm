import { computed, inject, Service, signal } from '@angular/core';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';

import { allowsAttachmentDownload } from '@common';
import { AuthService } from '@frontend/auth/auth-service';

import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { EmailsService } from '../emails-service';

const STALE_AFTER_MS = 5 * 60 * 1000;

/**
 * Which messages may load remote images: those the user asked for (until the page is reloaded) and
 * those from senders the user always wants to see (kept on the server). Shared, because the same
 * message can be on screen twice: in the reading pane and in the expanded view.
 *
 * Until the sender list has loaded, and if it cannot be loaded, images stay blocked.
 */
@Service()
export class EmailImagesStore {
  private readonly auth = inject(AuthService);
  private readonly queryClient = inject(QueryClient);
  private readonly svc = inject(EmailsService);

  private readonly shownEmailIds = signal<ReadonlySet<string>>(new Set());
  private readonly sendersKey = computed(() => ['email-image-senders', this.auth.getUserSignal()()?.id ?? null]);
  private readonly sendersQuery = injectQuery(() => ({
    queryKey: this.sendersKey(),
    queryFn: () => this.svc.getImageSenders(),
    staleTime: STALE_AFTER_MS,
  }));

  public isShownOnce(emailId: string): boolean {
    return this.shownEmailIds().has(emailId);
  }

  public isSenderAllowed(fromEmail: string | null | undefined): boolean {
    const address = (fromEmail ?? '').trim().toLowerCase();
    return address !== '' && (this.sendersQuery.data() ?? []).includes(address);
  }

  /** In spam, images stay blocked whatever the user chose elsewhere. */
  public mayShow(email: Pick<EmailType, 'id' | 'folder_id' | 'from_email'>): boolean {
    if (!allowsAttachmentDownload(email.folder_id)) return false;
    return this.isSenderAllowed(email.from_email) || this.isShownOnce(String(email.id));
  }

  public showOnce(emailId: string): void {
    this.shownEmailIds.update((ids) => new Set(ids).add(emailId));
  }

  /** Turning it off also blocks the images of this message again. Rejects if the server refuses. */
  public async setAlwaysShow(emailId: string, show: boolean): Promise<void> {
    const { sender_email } = await this.svc.setAlwaysShowImages(emailId, show);
    if (!show) {
      this.shownEmailIds.update((ids) => new Set([...ids].filter((id) => id !== emailId)));
    }
    this.queryClient.setQueryData<string[]>(this.sendersKey(), (senders = []) => {
      const others = senders.filter((sender) => sender !== sender_email);
      return show ? [...others, sender_email] : others;
    });
    await this.queryClient.invalidateQueries({ queryKey: this.sendersKey() });
  }
}
