import { z } from 'zod';

import { SITE_READY_FORM } from '../site-ready-forms';
import {
  SITE_FACTS_MAX,
  SITE_POINTS_MAX,
  SITE_TEMPLATES,
  SITE_TEMPLATE_INFO,
  SITE_TEXT_MAX,
  type SiteContent,
} from '../sites';
import { idSchema } from './core.schema';

const text = (what: string, max: number) => z.string().trim().max(max, `${what} can be at most ${max} characters`);

const max = SITE_TEXT_MAX;

/** Every text of a site. All of them may be blank: a blank line is not shown. */
export const SiteContentObj = z.object({
  name: text('The name', max.name),
  tagline: text('The line under the name', max.tagline),
  notice: text('The notice', max.notice),
  headline: text('The headline', max.headline),
  intro: text('The introduction', max.intro),
  facts: z
    .array(
      z.object({
        label: text('A label', max.factLabel),
        value: text('A detail', max.factValue),
      }),
    )
    .max(SITE_FACTS_MAX, `A site can show at most ${SITE_FACTS_MAX} details under the introduction`),
  points_title: text('A heading', max.title),
  points: z
    .array(
      z.object({
        title: text('A title', max.pointTitle),
        text: text('A description', max.pointText),
      }),
    )
    .max(SITE_POINTS_MAX, `A site can show at most ${SITE_POINTS_MAX} of these`),
  form_title: text('A heading', max.title),
  form_intro: text('A paragraph', max.paragraph),
  updates_title: text('A heading', max.title),
  updates_intro: text('A paragraph', max.paragraph),
  events_title: text('A heading', max.title),
  shifts_title: text('A heading', max.title),
  shifts_intro: text('A paragraph', max.paragraph),
  giving_title: text('A heading', max.title),
  giving_text: text('A paragraph', max.paragraph),
  giving_button: text('The button', max.button),
  address: text('The address', max.contact),
  hours: text('The opening hours', max.contact),
  phone: text('The phone number', max.contact),
  email: text('The email address', max.contact),
  quote: text('The quotation', max.quote),
  quote_by: text('The name under the quotation', max.quoteBy),
  directions: text('The directions', max.paragraph),
  footer_note: text('The small print', max.footerNote),
  photo_url: text('The picture', max.photoUrl),
}) satisfies z.ZodType<SiteContent>;

/** The id of a form or donation page, or null for none. */
const formChoice = z.string().uuid().nullable();

/** The same, or the ready-made form of the place, which the save then makes. */
const formOrReady = z.union([z.literal(SITE_READY_FORM), z.string().uuid()]).nullable();

/** Everything the editor saves. The colour must be one the template offers. */
export const SaveSiteObj = z
  .object({
    template: z.enum(SITE_TEMPLATES),
    accent: z.string().trim().toUpperCase(),
    content: SiteContentObj,
    main_form_id: formOrReady,
    updates_form_id: formOrReady,
    donation_form_id: formChoice,
    show_events: z.boolean(),
    show_shifts: z.boolean(),
    /** The campaign a ready-made form collects consent for; the office when absent. */
    campaign_id: idSchema.optional(),
  })
  .refine((site) => SITE_TEMPLATE_INFO[site.template].accents.includes(site.accent), {
    message: 'Choose one of the colours of this template',
    path: ['accent'],
  });
export type SaveSiteType = z.infer<typeof SaveSiteObj>;
