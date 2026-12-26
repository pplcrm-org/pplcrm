import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { emailSchema } from '@common';

import { PublicField } from '../../../shared/components/public-page/public-field';
import { PublicMessage } from '../../../shared/components/public-page/public-message';
import { PublicPage } from '../../../shared/components/public-page/public-page';
import { DonorPortalApiError, DonorPortalApiService, donorErrorMessage } from './donor-portal-api';

/**
 * The public /g page: a donor asks for their giving link by email. The confirmation copy is
 * IDENTICAL for every 200 whether or not the address matched anyone — this page must never reveal
 * who is in the org's records. A 429 gets an honest rate-limit message instead.
 */
@Component({
  selector: 'pc-donor-link-request-page',
  imports: [PublicField, PublicMessage, PublicPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <pc-public-page>
      @if (sent()) {
        <pc-public-message outcome="done" heading="Check your email" [orgName]="orgName()">
          <p>
            If that address matches our records, your giving link is on its way. It can take a few minutes to arrive.
          </p>
          <p>If nothing arrives, look in your spam folder or try the other address you may have used to donate.</p>
          <button type="button" class="btn btn-outline btn-primary mt-4 min-h-11" (click)="startAgain()">
            Use a different email address
          </button>
        </pc-public-message>
      } @else {
        <div class="pc-panel p-8">
          <h1 class="text-xl font-bold">Get your giving link</h1>
          <p class="mb-6 mt-1 text-sm leading-relaxed text-base-content/75">
            Enter the email address you used to donate and we will send you a private link to your giving page.
          </p>

          <form class="flex flex-col gap-5" (submit)="$event.preventDefault(); submit()" novalidate>
            <pc-public-field [question]="question" [error]="error() ?? undefined" (answered)="onInput($event)" />
            <button class="btn btn-primary min-h-11 w-full" [disabled]="submitting()" type="submit">
              @if (submitting()) {
                <span class="loading loading-spinner loading-sm"></span>
              }
              Email me my link
            </button>
          </form>
        </div>
      }
    </pc-public-page>
  `,
})
export class DonorLinkRequestPage {
  private readonly api = inject(DonorPortalApiService);

  protected readonly sent = signal(false);
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  /** Who the donor gives to. The server names it once a link was asked for. */
  protected readonly orgName = signal('');
  protected readonly question = {
    key: 'email',
    label: 'Email address',
    type: 'text',
    required: true,
    placeholder: 'you@example.com',
  };

  private email = '';

  protected onInput(value: string): void {
    this.email = value;
    if (this.error()) this.error.set(null);
  }

  protected startAgain(): void {
    this.email = '';
    this.sent.set(false);
  }

  protected async submit(): Promise<void> {
    if (this.submitting()) return;
    const email = this.email.trim();
    if (!emailSchema.safeParse(email).success) {
      this.error.set(
        email
          ? 'Enter a complete email address, like name@example.com.'
          : 'Enter the email address you used to donate.',
      );
      return;
    }

    this.submitting.set(true);
    try {
      const answer = await this.api.requestLink(email);
      this.orgName.set(answer.org_name ?? '');
      // One confirmation for every 200 — a match and a miss must be indistinguishable here.
      this.sent.set(true);
    } catch (err) {
      if (err instanceof DonorPortalApiError && err.status === 429) {
        this.error.set('Too many link requests right now. Wait a few minutes and try again.');
      } else if (err instanceof DonorPortalApiError && err.status === 404) {
        // The server answered; the request just named no known organization. Saying
        // "check your connection" here would be untrue.
        this.error.set(
          'This page could not tell which organization you give to. Use the link from one of their emails.',
        );
      } else {
        this.error.set(donorErrorMessage(err, 'We couldn’t reach the server. Check your connection and try again.'));
      }
    } finally {
      this.submitting.set(false);
    }
  }
}
