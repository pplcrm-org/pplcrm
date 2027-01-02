import { FORM_EMAIL_FIELD, FORM_NEWS_FIELD, normForm, type FormField, type FormType } from './schemas/web-forms.schema';

/**
 * The two forms a website comes with, so that a visitor can write to the organization and sign up for
 * its newsletter before anyone has made a form. Saving the site makes each one an ordinary, published
 * form in Forms, where its questions and messages can be changed; the site then stores that form's id.
 */

/** The places of a site that have a ready-made form. */
export const SITE_READY_PLACES = ['main', 'updates'] as const;
export type SiteReadyPlace = (typeof SITE_READY_PLACES)[number];

/** In place of a form's id when a site is saved: make the ready-made form of this place and show that. */
export const SITE_READY_FORM = 'ready';

export interface SiteReadyForm {
  name: string;
  type: FormType;
  description: string;
  submitLabel: string;
  thanksBody: string;
  confirmSubject: string;
  confirmBody: string;
  /** Emails the workspace about each response: a message waits for a reply, a sign-up does not. */
  notifyTeam: boolean;
  fields: readonly FormField[];
}

const nameField = (required: boolean): FormField => ({
  key: 'full_name',
  label: 'Full name',
  type: 'text',
  on: true,
  required,
});

export const SITE_READY_FORMS: Readonly<Record<SiteReadyPlace, SiteReadyForm>> = {
  main: {
    name: 'Website contact form',
    type: 'request',
    description: 'Send us a message.',
    submitLabel: 'Send',
    thanksBody: 'We have received your message.',
    confirmSubject: 'We received your message',
    confirmBody: 'Hi [First name],\n\nThanks for getting in touch. We have received your message.',
    notifyTeam: true,
    fields: normForm([
      nameField(true),
      FORM_EMAIL_FIELD,
      { key: 'mobile', label: 'Phone', type: 'text', on: true, required: false },
      // Optional, because the same form stands under "Add your name" and "Save my seat".
      { key: 'notes', label: 'Message', type: 'area', on: true, required: false },
      // Somebody with a question has not asked for a newsletter.
      FORM_NEWS_FIELD,
    ]),
  },
  updates: {
    name: 'Website newsletter sign-up',
    type: 'signup',
    description: 'Get our news by email.',
    submitLabel: 'Sign up',
    thanksBody: 'Thanks for signing up for our news.',
    confirmSubject: 'Thanks for signing up',
    confirmBody: 'Hi [First name],\n\nThanks for signing up for our newsletter.',
    notifyTeam: false,
    fields: normForm([nameField(false), FORM_EMAIL_FIELD]),
  },
};
