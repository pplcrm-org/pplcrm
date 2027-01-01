import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@uxcommon/components/icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Swap } from '@uxcommon/components/swap/swap';
import { TagItem } from '@uxcommon/components/tags/tagitem';
import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { TimeAgoPipe } from '@uxcommon/pipes/timeago.pipe';
import { CanWriteDirective } from '@uxcommon/write-access';

import { EmailsStore } from '../../services/store/emailstore';
import { EmailStateStore } from '../../services/store/email-state.store';
import { PersonsService } from '../../../persons/services/persons-service';
import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { SUPPORT_LEVELS, SUPPORT_LEVEL_LABELS } from '@common';
import { WorkspaceCurrencyService } from '../../../../shared/services/currency.service';
import { getUserErrorMessage } from '../../../../services/api/user-message';

interface RailTag {
  color?: string | null;
  name: string;
}

interface RailPerson {
  company_name?: string | null;
  email?: string | null;
  first_name?: string | null;
  id: string;
  issues?: RailTag[];
  last_name?: string | null;
  mobile?: string | null;
  preferred_contact?: string | null;
  /** How they stand with the campaign whose inbox the email is in. */
  standing?: {
    campaign_name: string | null;
    support_level: string | null;
    given: { currency: string; cents: number }[];
    last_knock: { at: Date | string; outcome: string } | null;
  };
  tags?: RailTag[];
}

/**
 * Person context rail (§5) — a 236px card giving the inbox a "who am I talking to"
 * answer. Reuses the person already resolved for the email header; adds no backend.
 * Collapses to a 48px strip that keeps the avatar initials (identity, never hidden).
 */
@Component({
  selector: 'pc-email-person-rail',
  imports: [
    CanWriteDirective,
    Icon,
    LoadFailed,
    LoadingBlock,
    RouterLink,
    Swap,
    TagItem,
    TimeAgoPipe,
    UserAvatarComponent,
  ],
  templateUrl: 'email-person-rail.html',
})
export class EmailPersonRail {
  protected readonly stateStore = inject(EmailStateStore);
  protected readonly store = inject(EmailsStore);
  private readonly personsSvc = inject(PersonsService);
  private readonly alertSvc = inject(AlertService);
  private readonly money = inject(WorkspaceCurrencyService);

  public readonly email = input<EmailType | null>(null);

  protected readonly collapsed = this.stateStore.personRailCollapsed;

  protected readonly addingToContacts = signal(false);

  /** Undefined until the email has been read; only then is it known whether the sender is in the CRM. */
  private readonly header = computed<unknown>(() => {
    const e = this.email();
    return e ? this.store.getEmailHeaderById(e.id)() : null;
  });
  protected readonly known = computed(() => this.header() !== undefined);
  protected readonly loadFailed = computed(() => {
    const e = this.email();
    return !this.known() && !!e && this.store.emailLoadFailed(e.id)();
  });

  protected readonly person = computed<RailPerson | null>(() => {
    const header = this.header();
    const p = (header as { person?: RailPerson } | null | undefined)?.person;
    return p ?? null;
  });

  /** Falls back to the raw sender when no person record is matched. */
  protected readonly displayName = computed<string>(() => {
    const p = this.person();
    if (p) {
      const full = `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim();
      if (full) return full;
      if (p.email) return p.email;
    }
    const e = this.email();
    return e?.from_email ?? 'Unknown sender';
  });

  /** Honest role subline: only what the tags/fields actually say (§0 — no faked data). */
  protected readonly subline = computed<string | null>(() => {
    const p = this.person();
    if (!p) return null;
    const parts: string[] = [];
    const tagNames = (p.tags ?? []).map((t) => t.name.toLowerCase());
    if (tagNames.includes('donor')) parts.push('Donor');
    else if (tagNames.includes('volunteer')) parts.push('Volunteer');
    if (p.company_name) parts.push(p.company_name);
    return parts.length ? parts.join(' · ') : null;
  });

  protected readonly tags = computed<RailTag[]>(() => this.person()?.tags ?? []);
  protected readonly issues = computed<RailTag[]>(() => this.person()?.issues ?? []);

  /** Support, gifts and the last knock, in words. Null when the campaign knows none of them. */
  protected readonly standing = computed(() => {
    const standing = this.person()?.standing;
    if (!standing) return null;
    const support = SUPPORT_LEVELS.find((level) => level === standing.support_level);
    const facts = {
      campaign: standing.campaign_name,
      support: support ? SUPPORT_LEVEL_LABELS[support] : null,
      given: standing.given.length > 0 ? this.money.formatTotals(standing.given) : null,
      knockedAt: standing.last_knock?.at ?? null,
    };
    return facts.support || facts.given || facts.knockedAt ? facts : null;
  });

  /** Said only when it is not email, which is how they are writing now. */
  protected readonly prefersPhone = computed(() => {
    const preferred = this.person()?.preferred_contact;
    return preferred === 'mobile' || preferred === 'home_phone';
  });

  protected retry(): void {
    const e = this.email();
    if (e) this.store.refreshEmailHeader(e.id);
  }

  protected toggle(): void {
    this.stateStore.togglePersonRail();
  }

  /** Creates a person from the unmatched sender; the rail then re-resolves the match (§5). */
  protected async addToContacts(): Promise<void> {
    const e = this.email();
    if (!e?.from_email || this.addingToContacts()) return;

    this.addingToContacts.set(true);
    try {
      await this.personsSvc.add({
        email: e.from_email,
        first_name: e.sender_first_name ?? this.guessFirstName(e.from_name),
        last_name: e.sender_last_name ?? this.guessLastName(e.from_name),
      });
      this.personsSvc.triggerRefresh();
      await this.store.refreshEmailHeader(e.id);
      this.alertSvc.showSuccess(`Added ${e.from_email} to your contacts.`);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t add the contact. Try again.'));
    } finally {
      this.addingToContacts.set(false);
    }
  }

  private guessFirstName(fromName: string | undefined): string | undefined {
    return fromName?.trim().split(/\s+/)[0];
  }

  private guessLastName(fromName: string | undefined): string | undefined {
    const parts = fromName?.trim().split(/\s+/) ?? [];
    return parts.length > 1 ? parts.slice(1).join(' ') : undefined;
  }
}
