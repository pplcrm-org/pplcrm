import type { PcIconNameType } from '@icons/icons.index';
import type { WorkflowExitCondition, WorkflowSendCondition, WorkflowTriggerType } from '@common';

import type { SequenceStepPayload } from './automations.model';

/**
 * Pre-built automation recipes (the Action Network insight: recipes beat a blank canvas).
 * Pure UI seed data: choosing one prefills the builder through the existing create + saveSteps
 * mutations, the workflow stays in draft, and the user reviews and activates it themselves.
 * Email bodies use the same {{first_name}} merge tokens as the newsletter composer; the drip
 * handler substitutes them per recipient at send time.
 */
export interface AutomationRecipe {
  id: string;
  icon: PcIconNameType;
  title: string;
  description: string;
  /** Prefilled workflow name. */
  name: string;
  trigger_type: WorkflowTriggerType;
  trigger_event_id: string | null;
  /** Sequence goals prefilled into "End the sequence early when...". */
  exit_conditions?: readonly WorkflowExitCondition[];
  steps: SequenceStepPayload[];
}

function emailStep(subject: string, paragraphs: string[], sendCondition?: WorkflowSendCondition): SequenceStepPayload {
  const html = paragraphs.map((p) => `<p>${p}</p>`).join('\n');
  const text = paragraphs.map((p) => p.replace(/<[^>]+>/g, '')).join('\n\n');
  return {
    kind: 'send_email',
    config: sendCondition ? { send_condition: sendCondition } : null,
    delay_days: 0,
    delay_unit: 'days',
    subject,
    preview_text: null,
    html_content: html,
    plain_text_content: text,
  };
}

function waitStep(days: number): SequenceStepPayload {
  return {
    kind: 'wait',
    config: null,
    delay_days: days,
    delay_unit: 'days',
    subject: null,
    preview_text: null,
    html_content: null,
    plain_text_content: null,
  };
}

export const AUTOMATION_RECIPES: readonly AutomationRecipe[] = [
  {
    id: 'welcome-series',
    icon: 'add-newsletter',
    title: 'Welcome new supporters',
    description: 'Welcome new subscribers, suggest ways to help and ask for a donation.',
    name: 'Welcome series',
    trigger_type: 'new_subscriber',
    trigger_event_id: null,
    // Someone who already chipped in should not get the soft ask at the end.
    exit_conditions: ['donated'],
    steps: [
      emailStep('Thanks for signing up', [
        'Hi {{first_name}},',
        'Thanks for joining our mailing list. In a few days, we’ll send you some ways to get involved.',
      ]),
      waitStep(3),
      emailStep('How to get involved', [
        'Hi {{first_name}},',
        'If there’s an issue you’d like us to work on, reply and tell us about it.',
        'You can also come to our next event or share our signup page with a friend.',
      ]),
      waitStep(7),
      emailStep('Would you consider a donation?', [
        'Hi {{first_name}},',
        'Would you consider making a small donation to support our work?',
        'Thanks for being part of it.',
      ]),
    ],
  },
  {
    id: 'donation-thank-you',
    icon: 'add-fundraising',
    title: 'Thank every donor',
    description: 'A same-day thank-you email, plus a task to send a personal note.',
    name: 'Donation thank-you',
    trigger_type: 'donation_recorded',
    trigger_event_id: null,
    steps: [
      emailStep('Thank you for your gift', [
        'Hi {{first_name}},',
        'Thank you for your donation. If you have questions about how we use donations, reply to this email.',
      ]),
      {
        kind: 'create_task',
        config: { task_title: 'Send a personal thank-you note to this donor' },
        delay_days: 0,
        delay_unit: 'days',
        subject: null,
        preview_text: null,
        html_content: null,
        plain_text_content: null,
      },
    ],
  },
  {
    id: 'volunteer-follow-up',
    icon: 'add-volunteer',
    title: 'Follow up after a shift',
    description: 'Thank volunteers who showed up, then invite them to their next shift two days later.',
    name: 'Volunteer follow-up',
    trigger_type: 'volunteer_shift_status',
    trigger_event_id: 'attended',
    steps: [
      emailStep('Thanks for volunteering', [
        'Hi {{first_name}},',
        'Thanks for helping out at your shift. Was there anything you wish you’d known before you started?',
        'Reply and let us know. Your feedback will help us prepare the next group of volunteers.',
      ]),
      waitStep(2),
      emailStep('Interested in another shift?', [
        'Hi {{first_name}},',
        'Check the volunteer page for upcoming shifts, or reply and let us know when you’re available.',
      ]),
    ],
  },
  {
    id: 'monthly-gift-failed',
    icon: 'exclamation-triangle',
    title: 'Rescue a monthly gift',
    description: 'When a monthly payment fails, send the donor the link where they can update their card.',
    name: 'Rescue a monthly gift',
    trigger_type: 'monthly_gift_failed',
    trigger_event_id: null,
    steps: [
      emailStep('We could not collect your monthly gift', [
        'Hi {{first_name}},',
        'Your monthly gift could not be collected this time. This is often because a card has expired.',
        'You can update your card here: {GivingPageUrl}',
        'If you have already done so, there is nothing you need to do. Thank you for your support.',
      ]),
    ],
  },
  {
    id: 'reengage-lapsed',
    icon: 'calendar',
    title: 'Re-engage quiet supporters',
    description:
      'Check in after 90 days without a recorded open. Follow up five days later unless they open or click an email.',
    name: 'Re-engage lapsed supporters',
    trigger_type: 'supporter_lapsed',
    trigger_event_id: '90',
    // The goal is re-engagement, so any open or click ends the sequence early.
    exit_conditions: ['opened_any_email', 'clicked_any_email'],
    steps: [
      emailStep('Still interested in our updates?', [
        'Hi {{first_name}},',
        'If you’d like to keep getting these emails, there’s nothing you need to do. You can unsubscribe using the link below.',
      ]),
      waitStep(5),
      emailStep(
        'What would you like to hear about?',
        [
          'Hi {{first_name}},',
          'Which updates would you find most useful?',
          'Reply with a topic you’d like us to cover in a future email.',
        ],
        'previous_not_opened',
      ),
      {
        kind: 'notify_team',
        config: { notify_message: 'This supporter finished the email sequence. Consider following up personally.' },
        delay_days: 0,
        delay_unit: 'days',
        subject: null,
        preview_text: null,
        html_content: null,
        plain_text_content: null,
      },
    ],
  },
] as const;
