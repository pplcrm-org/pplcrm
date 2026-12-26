import { Component, ElementRef, Injector, OnInit, afterNextRender, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { FormField, safeRedirectUrl } from '@common';

import { PublicOrgHeader } from '../../../shared/components/public-org-header/public-org-header';
import { PublicField } from '../../../shared/components/public-page/public-field';
import { PublicMessage } from '../../../shared/components/public-page/public-message';
import { PublicPage } from '../../../shared/components/public-page/public-page';
import { answerErrors, focusFirstError } from '../../../shared/public-answers';
import { apiBase, submitRefusalMessage, tenantQuery } from '../../../shared/public-pages';
import { PublicPageMeta } from '../../../shared/public-page-meta';

interface PublicForm {
  id: string;
  name: string;
  description: string | null;
  submit_label: string | null;
  thanks_title: string | null;
  thanks_body: string | null;
  redirect_url: string | null;
  fields: FormField[];
}

type PageState = 'loading' | 'open' | 'closed' | 'notfound' | 'error' | 'thanks';

/**
 * Unauthenticated public form page served at /f/:slug, outside the app shell. Fetches the form's
 * render config from the backend, collects a response with coach-don't-block validation, and posts
 * it to the existing public submit endpoint.
 */
@Component({
  selector: 'pc-public-form',
  imports: [PublicField, PublicMessage, PublicOrgHeader, PublicPage],
  host: { '(window:pageshow)': 'onPageShow($event)' },
  template: `
    <pc-public-page [loading]="state() === 'loading'">
      @let currentState = state();
      @switch (currentState) {
        @case ('loading') {}
        @case ('open') {
          <div class="pc-panel p-8">
            <pc-public-org-header class="mb-4 block" [name]="orgName()" />

            <h1 class="text-xl font-bold">{{ form()!.name }}</h1>
            @if (form()!.description) {
              <p class="mt-1 text-sm leading-relaxed text-base-content/75">{{ form()!.description }}</p>
            }

            <form class="mt-6 flex flex-col gap-5" (submit)="$event.preventDefault(); submit()" novalidate>
              @for (field of form()!.fields; track field.key) {
                <pc-public-field
                  [question]="field"
                  [error]="errors()[field.key]"
                  (answered)="setValue(field.key, $event)"
                />
              }

              @if (submitError()) {
                <p class="text-sm text-error" role="alert">{{ submitError() }}</p>
              }

              <button class="btn btn-primary min-h-11 w-full" [disabled]="submitting()" type="submit">
                @if (submitting()) {
                  <span class="loading loading-spinner loading-sm"></span>
                }
                {{ form()!.submit_label || 'Submit' }}
              </button>
            </form>
          </div>
        }
        @case ('thanks') {
          <pc-public-message outcome="done" [heading]="form()?.thanks_title || 'Thank you!'" [orgName]="orgName()">
            <p>{{ form()?.thanks_body || 'Your response has been recorded.' }}</p>
          </pc-public-message>
        }
        @case ('error') {
          <pc-public-message outcome="failed" heading="We couldn’t load this form" [canRetry]="true" (retry)="load()" />
        }
        @case ('notfound') {
          <pc-public-message heading="Form not found">
            <p>Check the address, or ask the organization that sent you here for a new link.</p>
          </pc-public-message>
        }
        @case ('closed') {
          <pc-public-message heading="This form is closed" [orgName]="orgName()">
            <p>{{ orgName() || 'The organization' }} isn’t taking new responses here right now.</p>
          </pc-public-message>
        }
        @default never;
      }
    </pc-public-page>
  `,
})
export class PublicFormComponent implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly route = inject(ActivatedRoute);

  protected readonly state = signal<PageState>('loading');
  private readonly pageMeta = inject(PublicPageMeta);
  protected readonly orgName = signal('');
  protected readonly form = signal<PublicForm | null>(null);
  protected readonly errors = signal<Record<string, string>>({});
  protected readonly submitError = signal<string | null>(null);
  protected readonly submitting = signal(false);

  private readonly values = new Map<string, string>();

  public ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    const slug = this.route.snapshot.paramMap.get('slug');
    if (!slug) {
      this.state.set('notfound');
      this.pageMeta.setNotFound('form');
      return;
    }
    try {
      const res = await fetch(`${apiBase()}/api/forms/f/${encodeURIComponent(slug)}${tenantQuery()}`);
      if (res.status === 404) {
        this.state.set('notfound');
        this.pageMeta.setNotFound('form');
        return;
      }
      // Anything but a 404 says nothing about the form itself (rate limit, outage, bad gateway).
      if (!res.ok) {
        this.state.set('error');
        return;
      }
      const data = await res.json();
      if (data?.orgName) this.orgName.set(String(data.orgName));
      if (data?.status === 'open' && data.form) {
        this.form.set(data.form as PublicForm);
        this.state.set('open');
      } else if (data?.status === 'closed') {
        this.state.set('closed');
      } else {
        this.state.set('error');
        return;
      }
      // Tab title and share card, now that the org and form names are known.
      this.pageMeta.set(this.form()?.name ?? '', this.orgName(), this.form()?.description ?? undefined);
    } catch {
      this.state.set('error');
    }
  }

  /**
   * Coming back with the Back button can show this page as it was left: still sending. The `pageshow`
   * event of a page that was loaded normally is not `persisted`.
   */
  protected onPageShow(event: PageTransitionEvent): void {
    if (event.persisted) this.submitting.set(false);
  }

  protected setValue(key: string, value: string): void {
    this.values.set(key, value);
    if (this.errors()[key]) {
      this.errors.update((e) => {
        const next = { ...e };
        delete next[key];
        return next;
      });
    }
  }

  protected async submit(): Promise<void> {
    const form = this.form();
    if (!form || this.submitting()) return;

    const errors = answerErrors(form.fields, this.values);
    this.errors.set(errors);
    if (Object.keys(errors).length > 0) {
      afterNextRender(() => focusFirstError(this.host.nativeElement, form.fields, errors), { injector: this.injector });
      return;
    }

    this.submitting.set(true);
    this.submitError.set(null);
    let leaving = false;
    try {
      const payload: Record<string, string> = {};
      for (const [key, value] of this.values.entries()) payload[key] = value;

      const slug = this.route.snapshot.paramMap.get('slug') ?? '';
      const res = await fetch(`${apiBase()}/api/forms/submit/${encodeURIComponent(slug)}${tenantQuery()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.submitError.set(
          submitRefusalMessage(res.status, data, {
            refused: 'Your response wasn’t submitted. Check your answers and try again.',
            unconfirmed: 'We couldn’t confirm your response. Check with the organizer before submitting it again.',
          }),
        );
        return;
      }
      // Assigning `window.location.href` is a raw navigation Angular's sanitizer never inspects,
      // so a `javascript:` or `data:` value coming back from the API would execute here. The
      // server filters this too; checking again at the sink is what makes the sink itself safe.
      // Anything refused falls through to the normal thank-you state rather than navigating.
      const redirect = safeRedirectUrl(data?.redirect_url);
      if (redirect) {
        // The browser shows this page until the next one answers. The button stays off meanwhile, or a
        // second click would send the response again.
        leaving = true;
        window.location.href = redirect;
        return;
      }
      this.state.set('thanks');
    } catch {
      this.submitError.set('We lost the connection. Check with the organizer before submitting again.');
    } finally {
      if (!leaving) this.submitting.set(false);
    }
  }
}
