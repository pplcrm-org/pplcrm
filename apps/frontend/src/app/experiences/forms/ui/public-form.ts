import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { FormField, PREVIEW_LINK_PARAM, safeRedirectUrl } from '@common';

import { PublicField } from '../../../shared/components/public-page/public-field';
import { PublicMessage } from '../../../shared/components/public-page/public-message';
import { PublicPage } from '../../../shared/components/public-page/public-page';
import { answerErrors, focusFirstError } from '../../../shared/public-answers';
import { publicApiBase, submitRefusalMessage, tenantQuery } from '../../../shared/public-pages';
import { PublicPageMeta } from '../../../shared/public-page-meta';

export interface PublicForm {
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
 *
 * With `embeddedSlug` it is one part of another page (the organization's one-page website): the same
 * live form, without the page around it, its heading, or the tab title.
 */
@Component({
  selector: 'pc-public-form',
  imports: [NgTemplateOutlet, PublicField, PublicMessage, PublicPage],
  host: { '(window:pageshow)': 'onPageShow($event)' },
  template: `
    <ng-template #body>
      @let currentState = state();
      @switch (currentState) {
        @case ('loading') {
          @if (embedded()) {
            <div class="skeleton h-40 w-full" role="status"><span class="sr-only">Loading…</span></div>
          }
        }
        @case ('open') {
          @if (previewOnly()) {
            <p class="mb-3 rounded-field bg-base-200 px-3 py-2 text-sm" data-testid="preview-bar">
              <strong>Private preview.</strong> Only people with this link can see this form. It is not published yet,
              so it sends nothing.
            </p>
          }
          <div [class]="embedded() ? '' : 'pc-panel p-6'">
            @if (!embedded()) {
              <h1 class="text-xl font-bold">{{ form()!.name }}</h1>
              @if (form()!.description) {
                <p class="mt-1 text-sm leading-relaxed text-base-content/75">{{ form()!.description }}</p>
              }
            }

            <form
              class="flex flex-col gap-5"
              [class.mt-6]="!embedded()"
              [attr.aria-label]="embedded() ? form()!.name : null"
              (submit)="$event.preventDefault(); submit()"
              novalidate
            >
              @for (field of form()!.fields; track field.key) {
                <pc-public-field
                  [question]="field"
                  [scope]="embeddedSlug() ?? ''"
                  [error]="errors()[field.key]"
                  (answered)="setValue(field.key, $event)"
                />
              }

              @if (submitError()) {
                <p class="text-sm text-error" role="alert">{{ submitError() }}</p>
              }

              <button class="btn btn-primary min-h-11 w-full" [disabled]="submitting() || sendsNothing()" type="submit">
                @if (submitting()) {
                  <span class="loading loading-spinner loading-sm"></span>
                }
                {{ form()!.submit_label || 'Submit' }}
              </button>
              @if (inert()) {
                <p class="text-sm text-base-content/75">This is a preview. Nothing is sent from here.</p>
              }
            </form>
          </div>
        }
        @case ('thanks') {
          <pc-public-message outcome="done" [heading]="form()?.thanks_title || 'Thank you!'">
            <p>{{ form()?.thanks_body || 'Your response has been recorded.' }}</p>
          </pc-public-message>
        }
        @case ('error') {
          <pc-public-message outcome="failed" heading="We couldn’t load this form" [canRetry]="true" (retry)="load()" />
        }
        @case ('notfound') {
          @if (embedded()) {
            <p class="text-sm text-base-content/75">This form isn’t available right now.</p>
          } @else {
            <pc-public-message heading="Form not found">
              <p>Check the address, or ask the organization that sent you here for a new link.</p>
            </pc-public-message>
          }
        }
        @case ('closed') {
          @if (embedded()) {
            <p class="text-sm text-base-content/75">This form isn’t taking new responses right now.</p>
          } @else {
            <pc-public-message heading="This form is closed">
              <p>{{ orgName() || 'The organization' }} isn’t taking new responses here right now.</p>
            </pc-public-message>
          }
        }
        @default never;
      }
    </ng-template>

    @if (embedded()) {
      <ng-container [ngTemplateOutlet]="body" />
    } @else {
      <pc-public-page [orgName]="orgName()" [loading]="state() === 'loading'">
        <ng-container [ngTemplateOutlet]="body" />
      </pc-public-page>
    }
  `,
})
export class PublicFormComponent implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly route = inject(ActivatedRoute);

  /** The address part of the form, to show it inside another page. Left out on /f/:slug, which reads the address. */
  public readonly embeddedSlug = input<string | null | undefined>(null);
  /** With `embeddedSlug`: the organization's subdomain, where the page's address does not say it (a preview in the CRM). */
  public readonly tenant = input<string | null>(null);
  /** The form itself, for a preview of one that does not exist yet. Nothing is fetched then. */
  public readonly definition = input<PublicForm | null>(null);
  /** Shows the form but sends nothing: for a preview. */
  public readonly inert = input(false);
  /** The server answered a private preview link: the form is a draft, shown to whoever holds the link. */
  protected readonly previewOnly = signal(false);
  protected readonly sendsNothing = computed(() => this.inert() || this.previewOnly());

  // The router sets every input it has no value for to undefined on /f/:slug, so both mean "not embedded".
  protected readonly embedded = computed(() => this.embeddedSlug() != null);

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
    const definition = this.definition();
    if (definition) {
      this.form.set(definition);
      this.state.set('open');
      return;
    }
    this.state.set('loading');
    const slug = this.slug();
    if (!slug) {
      this.showNotFound();
      return;
    }
    try {
      const res = await fetch(`${publicApiBase()}/api/forms/f/${encodeURIComponent(slug)}${this.loadQuery()}`);
      if (res.status === 404) {
        this.showNotFound();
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
        this.previewOnly.set(data.preview === true);
        this.state.set('open');
      } else if (data?.status === 'closed') {
        this.state.set('closed');
      } else {
        this.state.set('error');
        return;
      }
      // Tab title and share card, now that the org and form names are known. Inside another page they are that page's.
      if (!this.embedded()) {
        this.pageMeta.set(this.form()?.name ?? '', this.orgName(), this.form()?.description ?? undefined);
        if (this.previewOnly()) this.pageMeta.markPrivate();
      }
    } catch {
      this.state.set('error');
    }
  }

  private slug(): string | null {
    return this.embeddedSlug() ?? this.route.snapshot.paramMap.get('slug');
  }

  /** The query of the request for the form: the organization, and the word of a private preview link if the address has one. */
  private loadQuery(): string {
    const params = new URLSearchParams(this.tenantQuery());
    const word = this.embedded() ? null : new URLSearchParams(window.location.search).get(PREVIEW_LINK_PARAM);
    if (word) params.set(PREVIEW_LINK_PARAM, word);
    const query = params.toString();
    return query ? `?${query}` : '';
  }

  private tenantQuery(): string {
    const tenant = this.tenant();
    return tenant ? `?t=${encodeURIComponent(tenant)}` : tenantQuery();
  }

  private showNotFound(): void {
    this.state.set('notfound');
    if (!this.embedded()) this.pageMeta.setNotFound('form');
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
    if (!form || this.submitting() || this.sendsNothing()) return;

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

      const slug = this.slug() ?? '';
      const res = await fetch(`${publicApiBase()}/api/forms/submit/${encodeURIComponent(slug)}${this.tenantQuery()}`, {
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
