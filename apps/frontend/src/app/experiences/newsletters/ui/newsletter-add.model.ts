import type { AiReviewStatus, PreflightBand, PreflightFinding } from '@common';
import type { PcIconNameType } from '@icons/icons.index';

import type { NewslettersService } from '../services/newsletters-service';

/**
 * Types and fixed copy shared by the newsletter wizard (`newsletter-add.ts`), its shared state
 * (`newsletter-add.state.ts`) and its step components (`parts/`).
 */

export type TemplatePreset = 'welcome' | 'product' | 'newsletter' | 'empty';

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

/** Sentence-case, heroicon-backed metadata for the four starting templates. */
export const TEMPLATE_OPTIONS: ReadonlyArray<{
  id: TemplatePreset;
  name: string;
  description: string;
  icon: PcIconNameType;
}> = [
  {
    id: 'welcome',
    name: 'Welcome email',
    description: 'A short welcome with a personal greeting.',
    icon: 'envelope',
  },
  {
    id: 'product',
    name: 'Announcement',
    description: 'Invite people to an event and ask them to RSVP.',
    icon: 'megaphone',
  },
  {
    id: 'newsletter',
    name: 'Weekly digest',
    description: 'Prompts for news, upcoming events and volunteer opportunities.',
    icon: 'queue-list',
  },
  {
    id: 'empty',
    name: 'Empty canvas',
    description: 'Start with a heading and add your own content.',
    icon: 'document',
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
