import { Icon } from '@icons/icon';
import { PublicOrgHeader } from '../../../shared/components/public-org-header/public-org-header';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { FormField, contactFieldInput, safeRedirectUrl } from '../../../../../../../libs/common/src';

import { answerErrorId, answerErrors, answerHelpId, answerId, focusFirstError } from '../../../shared/public-answers';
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
  imports: [Icon, NgTemplateOutlet, PublicOrgHeader],
  host: { '(window:pageshow)': 'onPageShow($event)' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex min-h-screen items-center justify-center bg-base-200 px-4 py-10">
      @switch (state()) {
        @case ('loading') {
          <span class="loading loading-spinner loading-lg text-primary"></span>
        }
        @case ('open') {
          <div class="w-full max-w-[440px] pc-panel p-8">
            <pc-public-org-header class="mb-4 block" [name]="orgName()" />

            <h1 class="mb-1 text-xl font-bold text-base-content">{{ form()!.name }}</h1>
            @if (form()!.description) {
              <p class="mb-6 text-sm leading-relaxed text-base-content/60">{{ form()!.description }}</p>
            } @else {
              <div class="mb-6"></div>
            }

            <form class="flex flex-col gap-5" (submit)="$event.preventDefault(); submit()" novalidate>
              @for (field of form()!.fields; track field.key) {
                @let error = errors()[field.key];
                @if (field.type === 'checks') {
                  <fieldset class="flex flex-col gap-2" [attr.aria-describedby]="describedBy(field)">
                    <legend class="mb-2 text-sm font-medium text-base-content">
                      {{ field.label }}
                      @if (field.required) {
                        <span class="text-error" aria-hidden="true">*</span>
                        <span class="sr-only">(required)</span>
                      }
                    </legend>
                    @for (opt of field.options ?? []; track opt; let first = $first) {
                      <label class="flex items-center gap-2 text-sm text-base-content">
                        <input
                          type="checkbox"
                          class="checkbox checkbox-sm"
                          [attr.data-answer]="first ? field.key : null"
                          [attr.aria-describedby]="first && error ? answerErrorId(field.key) : null"
                          (change)="toggleCheck(field.key, opt)"
                        />
                        {{ opt }}
                      </label>
                    }
                    <ng-container [ngTemplateOutlet]="notes" [ngTemplateOutletContext]="{ field, error }" />
                  </fieldset>
                } @else {
                  <div class="flex flex-col gap-2">
                    <label
                      class="text-sm font-medium text-base-content"
                      [attr.id]="answerId(field.key) + '-label'"
                      [attr.for]="answerId(field.key)"
                    >
                      {{ field.label }}
                      @if (field.required) {
                        <span class="text-error" aria-hidden="true">*</span>
                      }
                    </label>

                    @switch (field.type) {
                      @case ('area') {
                        <textarea
                          class="textarea textarea-bordered min-h-[76px] w-full resize-none text-sm"
                          [class.textarea-error]="!!error"
                          [id]="answerId(field.key)"
                          [attr.data-answer]="field.key"
                          [attr.aria-required]="field.required"
                          [attr.aria-invalid]="!!error"
                          [attr.aria-describedby]="describedBy(field)"
                          [placeholder]="field.placeholder ?? ''"
                          (input)="setValue(field.key, $any($event.target).value)"
                        ></textarea>
                      }
                      @case ('select') {
                        <select
                          class="select select-bordered w-full text-sm"
                          [class.select-error]="!!error"
                          [id]="answerId(field.key)"
                          [attr.data-answer]="field.key"
                          [attr.aria-required]="field.required"
                          [attr.aria-invalid]="!!error"
                          [attr.aria-describedby]="describedBy(field)"
                          (change)="setValue(field.key, $any($event.target).value)"
                        >
                          <option value="">Choose…</option>
                          @for (opt of field.options ?? []; track opt) {
                            <option [value]="opt">{{ opt }}</option>
                          }
                        </select>
                      }
                      @case ('checkbox') {
                        <label class="flex items-center gap-2 text-sm text-base-content">
                          <input
                            type="checkbox"
                            class="checkbox checkbox-sm"
                            [id]="answerId(field.key)"
                            [attr.data-answer]="field.key"
                            [attr.aria-labelledby]="answerId(field.key) + '-label ' + answerId(field.key) + '-yes'"
                            [attr.aria-required]="field.required"
                            [attr.aria-invalid]="!!error"
                            [attr.aria-describedby]="describedBy(field)"
                            (change)="setValue(field.key, $any($event.target).checked ? 'yes' : '')"
                          />
                          <span [attr.id]="answerId(field.key) + '-yes'">Yes</span>
                        </label>
                      }
                      @default {
                        @let kind = contactFieldInput(field.key);
                        <input
                          class="input input-bordered w-full text-sm"
                          [class.input-error]="!!error"
                          [id]="answerId(field.key)"
                          [type]="kind.type"
                          [attr.autocomplete]="kind.autocomplete"
                          [attr.data-answer]="field.key"
                          [attr.aria-required]="field.required"
                          [attr.aria-invalid]="!!error"
                          [attr.aria-describedby]="describedBy(field)"
                          [placeholder]="field.placeholder ?? ''"
                          (input)="setValue(field.key, $any($event.target).value)"
                        />
                      }
                    }
                    <ng-container [ngTemplateOutlet]="notes" [ngTemplateOutletContext]="{ field, error }" />
                  </div>
                }
              }

              <ng-template #notes let-field="field" let-error="error">
                @if (error) {
                  <span class="text-xs text-error" [id]="answerErrorId(field.key)">{{ error }}</span>
                }
                @if (field.help) {
                  <span class="text-xs text-base-content/60" [id]="answerHelpId(field.key)">{{ field.help }}</span>
                }
              </ng-template>

              @if (submitError()) {
                <p class="text-sm text-error" role="alert">{{ submitError() }}</p>
              }

              <button class="btn btn-primary mt-1 w-full" [disabled]="submitting()" type="submit">
                @if (submitting()) {
                  <span class="loading loading-spinner loading-sm"></span>
                }
                {{ form()!.submit_label || 'Submit' }}
              </button>
            </form>

            <p class="mt-6 text-center text-xs text-base-content/60">Powered by pplCRM</p>
          </div>
        }
        @case ('thanks') {
          <div class="w-full max-w-[440px] pc-panel p-8 text-center">
            <div class="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-success/10 text-success">
              <pc-icon name="check-circle" [size]="7"></pc-icon>
            </div>
            <h1 class="mb-2 text-xl font-bold text-base-content">{{ form()?.thanks_title || 'Thank you!' }}</h1>
            <p class="text-sm text-base-content/60">{{ form()?.thanks_body || 'Your response has been recorded.' }}</p>
          </div>
        }
        @case ('error') {
          <div class="w-full max-w-[440px] pc-panel p-8 text-center" role="alert">
            <h1 class="mb-2 text-xl font-bold text-base-content">We couldn’t load this form</h1>
            <p class="text-sm text-base-content/60">Refresh the page to try again.</p>
          </div>
        }
        @case ('notfound') {
          <div class="w-full max-w-[440px] pc-panel p-8 text-center">
            <h1 class="mb-2 text-xl font-bold text-base-content">Form not found</h1>
            <p class="text-sm text-base-content/60">Check the address and try again.</p>
          </div>
        }
        @case ('closed') {
          <div class="w-full max-w-[440px] pc-panel p-8 text-center">
            <h1 class="mb-2 text-xl font-bold text-base-content">This form is closed</h1>
            <p class="text-sm text-base-content/60">{{ orgName() }} isn’t taking new responses here right now.</p>
          </div>
        }
      }
    </div>
  `,
})
export class PublicFormComponent implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly route = inject(ActivatedRoute);

  protected readonly answerErrorId = answerErrorId;
  protected readonly answerHelpId = answerHelpId;
  protected readonly answerId = answerId;
  protected readonly contactFieldInput = contactFieldInput;

  protected readonly state = signal<PageState>('loading');
  private readonly pageMeta = inject(PublicPageMeta);
  protected readonly orgName = signal('Our organization');
  protected readonly form = signal<PublicForm | null>(null);
  protected readonly errors = signal<Record<string, string>>({});
  protected readonly submitError = signal<string | null>(null);
  protected readonly submitting = signal(false);

  private readonly values = new Map<string, string>();
  private readonly checks = new Map<string, Set<string>>();

  public ngOnInit(): void {
    void this.load();
  }

  private async load(): Promise<void> {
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

  /** The texts a screen reader reads after the label: what is wrong, then the help. */
  protected describedBy(field: FormField): string | null {
    const ids = [
      ...(this.errors()[field.key] ? [answerErrorId(field.key)] : []),
      ...(field.help ? [answerHelpId(field.key)] : []),
    ];
    return ids.length ? ids.join(' ') : null;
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

  protected toggleCheck(key: string, opt: string): void {
    const set = this.checks.get(key) ?? new Set<string>();
    if (set.has(opt)) set.delete(opt);
    else set.add(opt);
    this.checks.set(key, set);
    this.values.set(key, Array.from(set).join(', '));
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
