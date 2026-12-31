import { Service, computed, signal } from '@angular/core';
import { subscriberCapForQuantity, maxQuantity } from '@common';
import type { BillingInterval, OrgMode } from '@common';

import type { CostQuestion, MailchimpContacts, Needs } from './price-math';

interface Example {
  readonly contacts: number;
  readonly subscribers: number;
  readonly needs: Needs;
}

const NEWSLETTERS: Needs = { newsletters: true, inbox: false, campaign: false };

export const GENERAL_EXAMPLE: Example = { contacts: 25_000, subscribers: 2_500, needs: NEWSLETTERS };
/** What the calculator starts with for each kind of organization. */
export const EXAMPLES: Readonly<Record<OrgMode, Example>> = {
  office: { contacts: 100_000, subscribers: 2_500, needs: { ...NEWSLETTERS, inbox: true } },
  campaign: { contacts: 100_000, subscribers: 2_500, needs: { ...NEWSLETTERS, campaign: true } },
  nonprofit: GENERAL_EXAMPLE,
  church: { contacts: 5_000, subscribers: 1_000, needs: NEWSLETTERS },
};

export const MAX_SUBSCRIBERS = subscriberCapForQuantity('movement', maxQuantity('movement'));
export const MAX_CONTACTS = 5_000_000;
const FIRST_CAMPAIGN_MONTHS = 3;
const FIRST_INBOX_USERS = 3;
export const MAX_INBOX_USERS = 50;

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(Math.round(value), min), max);

/**
 * What the visitor told us about their organization. It lasts while they move around the site, so the
 * homepage, /pricing and /compare show the same numbers. Nothing is stored in the browser.
 */
@Service()
export class PriceChoices {
  private readonly chosenAudience = signal<OrgMode | null>(null);
  /** The number edited last wins when the two can't both be true, and the other one is kept for later. */
  private readonly people = signal<{ contacts: number; subscribers: number; last: 'contacts' | 'subscribers' }>({
    contacts: GENERAL_EXAMPLE.contacts,
    subscribers: GENERAL_EXAMPLE.subscribers,
    last: 'contacts',
  });
  private readonly chosenNeeds = signal<Needs>(GENERAL_EXAMPLE.needs);
  private peopleEdited = false;
  private needsEdited = false;

  public readonly audience = this.chosenAudience.asReadonly();
  public readonly needs = this.chosenNeeds.asReadonly();
  /** Every subscriber is a contact too, so there are never fewer contacts than subscribers. */
  public readonly contacts = computed(() => {
    const { contacts, subscribers, last } = this.people();
    return last === 'subscribers' ? Math.max(contacts, subscribers) : contacts;
  });
  public readonly subscribers = computed(() => {
    const { contacts, subscribers, last } = this.people();
    return last === 'contacts' ? Math.min(contacts, subscribers) : subscribers;
  });

  /** Monthly first, because the add-on and the other tools are sold by the month. */
  public readonly interval = signal<BillingInterval>('month');
  public readonly campaignMonths = signal(FIRST_CAMPAIGN_MONTHS);
  /** Starts with the comparison that is kindest to the other tools. */
  public readonly mailchimpContacts = signal<MailchimpContacts>('subscribers');
  public readonly inboxUsers = signal(FIRST_INBOX_USERS);

  /** Everything a price depends on, for the needs the visitor chose or for others. */
  public question(needs: Needs = this.needs()): CostQuestion {
    return {
      contacts: this.contacts(),
      subscribers: this.subscribers(),
      interval: this.interval(),
      needs,
      campaignMonths: this.campaignMonths(),
      inboxUsers: this.inboxUsers(),
      mailchimpContacts: this.mailchimpContacts(),
    };
  }

  /** Numbers and needs that the visitor hasn't changed follow the organization. */
  public setAudience(audience: OrgMode | null): void {
    this.chosenAudience.set(audience);
    const { contacts, subscribers, needs } = audience ? EXAMPLES[audience] : GENERAL_EXAMPLE;
    if (!this.peopleEdited) this.people.set({ contacts, subscribers, last: 'contacts' });
    if (!this.needsEdited) this.chosenNeeds.set(needs);
  }

  public setContacts(count: number): void {
    this.peopleEdited = true;
    this.people.update((people) => ({ ...people, contacts: clamp(count, 0, MAX_CONTACTS), last: 'contacts' }));
  }

  public setSubscribers(count: number): void {
    this.peopleEdited = true;
    this.people.update((people) => ({ ...people, subscribers: clamp(count, 0, MAX_SUBSCRIBERS), last: 'subscribers' }));
  }

  public setNeed(need: keyof Needs, wanted: boolean): void {
    this.needsEdited = true;
    this.chosenNeeds.update((needs) => ({ ...needs, [need]: wanted }));
  }

  public setInboxUsers(count: number): void {
    this.inboxUsers.set(clamp(count, 1, MAX_INBOX_USERS));
  }
}
