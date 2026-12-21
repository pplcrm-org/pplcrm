import type { AiReviewStatus, PreflightBand, PreflightFinding } from '@common';
import type { PcIconNameType } from '@icons/icons.index';

import type { NewslettersService } from '../services/newsletters-service';
import type { TemplatePreset } from './newsletter-templates';

/**
 * Types and fixed copy shared by the newsletter wizard (`newsletter-add.ts`), its shared state
 * (`newsletter-add.state.ts`) and its step components (`parts/`).
 */

export type { TemplatePreset } from './newsletter-templates';

/** What the Template step has selected: a built-in preset or a user-saved template. */
export type TemplateSelection = { kind: 'preset'; id: TemplatePreset } | { kind: 'saved'; id: string };

export type TimingMode = 'now' | 'schedule';

/** The three detail fields the wizard validates before it lets the user reach the review step. */
export type DetailField = 'subject' | 'fromName' | 'fromAddress';

export interface RegularNewsletterPayload {
  subject: string;
  previewText: string;
  fromName: string;
  fromAddress: string;
  htmlContent: string;
  plainTextContent: string;
  includeLists: string[];
  includeTags: string[];
  excludeLists: string[];
  excludeTags: string[];
  timingMode: TimingMode;
  scheduledDate: string;
  scheduledTime: string;
}

export const EMPTY_REGULAR_PAYLOAD: RegularNewsletterPayload = {
  subject: '',
  previewText: '',
  fromName: '',
  fromAddress: '',
  htmlContent: '',
  plainTextContent: '',
  includeLists: [],
  includeTags: [],
  excludeLists: [],
  excludeTags: [],
  timingMode: 'now',
  scheduledDate: '',
  scheduledTime: '',
};

/** Deliverability-check view model: a full server run, or the instant local quick check. */
export interface PreflightView {
  score: number;
  band: PreflightBand;
  findings: PreflightFinding[];
  kind: 'full' | 'quick';
  aiStatus: AiReviewStatus;
}

/** The monthly send allowance as the server reports it. */
export type SendQuota = Awaited<ReturnType<NewslettersService['getSendQuota']>>;

/** One entry of the workspace's `communications.verified_domains` setting. */
export interface VerifiedDomainEntry {
  domain?: string;
  status?: string;
}

/**
 * Sentence-case, heroicon-backed metadata for the built-in starting templates, in the order the
 * Template step shows them. The empty canvas comes first and is the wizard's default.
 */
export const TEMPLATE_OPTIONS: ReadonlyArray<{
  id: TemplatePreset;
  name: string;
  description: string;
  icon: PcIconNameType;
}> = [
  {
    id: 'empty',
    name: 'Empty canvas',
    description: 'Start with a heading and add your own content.',
    icon: 'document',
  },
  {
    id: 'newsletter',
    name: 'Weekly digest',
    description: 'Prompts for news, upcoming events and volunteer opportunities.',
    icon: 'queue-list',
  },
  {
    id: 'appeal',
    name: 'Fundraising appeal',
    description: 'A story, a specific goal and deadline, and a donate button.',
    icon: 'currency-dollar',
  },
  {
    id: 'event',
    name: 'Event invitation',
    description: 'When and where, with an RSVP button.',
    icon: 'calendar',
  },
  {
    id: 'action',
    name: 'Action alert',
    description: 'Ask supporters to take one action now: sign, call or show up.',
    icon: 'megaphone',
  },
  {
    id: 'election-day',
    name: 'Election day reminder',
    description: 'When and where to vote, what to bring, and how to get a ride.',
    icon: 'map-pin',
  },
  {
    id: 'thanks',
    name: 'Thank you',
    description: 'Thank supporters and show what you achieved together.',
    icon: 'hand-thumb-up',
  },
  {
    id: 'welcome',
    name: 'Welcome email',
    description: 'A short welcome with a personal greeting.',
    icon: 'envelope',
  },
];

export const DEMO_SEND_TOOLTIP = 'Remove the demo data before sending newsletters.';
export const SUBJECT_COACH = 'Add a subject line.';
export const FROM_NAME_COACH = 'Enter the sender name people will see in their inbox.';
export const FROM_ADDRESS_COACH = 'Choose a verified sender address.';
export const SCHEDULE_COACH = 'Pick a send date and time, or switch to "Send now".';
// Sending identity is workspace config, not personal — the `communications` section is only
// registered under /workspace. (/settings/communications resolved to an empty page.)
export const COMMS_SETTINGS_LINK = '/workspace/communications';
export const VERIFY_SENDER_LINK = '/workspace/communications';
