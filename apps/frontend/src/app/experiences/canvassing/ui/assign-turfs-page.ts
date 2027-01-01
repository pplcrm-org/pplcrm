import { Component, type OnInit, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf, formatNumber } from '@uxcommon/number-text';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { OrgModeService } from '../../../services/org-mode.service';
import { confirmDiscard, warnBeforeTabCloses } from '../../../services/unsaved-changes-guard';
import { volunteerLinkDeliverySentence } from '../../../shared/public-pages';
import { CanvassingService, type AssignableVolunteer, type TurfListItem } from '../services/canvassing-service';
import { VolunteerPicker } from './volunteer-picker';

/** One person chosen for one turf. */
interface Pairing {
  turf: TurfListItem;
  volunteer: AssignableVolunteer;
}

interface LinkRow {
  key: string;
  personId: string;
  name: string;
  turf: string;
  how: string;
  tone: '' | 'text-warning' | 'text-error';
}

type Step = 'choose' | 'review' | 'sent';

const NO_CONTACT =
  'No email, or mobile in Canada or the US, on file, so they are not added. Add one to their record first.';
const TEXT_LIMIT_NO_EMAIL =
  'Added, but the link can’t go by text, because the text message limit is reached. They have no email on file.';

const reachable = (v: AssignableVolunteer): boolean => v.can_email || v.can_text;

const keyOf = (p: Pairing): string => `${p.turf.id}:${p.volunteer.person_id}`;

function howReached(v: AssignableVolunteer): string {
  if (v.can_email && v.can_text) return 'Email and text';
  return v.can_email ? 'Email only' : 'Text only';
}

/**
 * Put volunteers on many turfs from one screen.
 *
 * Adding someone to a turf emails and texts them their link at once. So nothing is saved while people
 * are being chosen: the choices are checked as one list first, and then all the links go out together.
 */
@Component({
  selector: 'pc-assign-turfs-page',
  imports: [EmptyState, Icon, LoadFailed, RouterLink, VolunteerPicker],
  templateUrl: './assign-turfs-page.html',
})
export class AssignTurfsPage implements OnInit {
  private readonly alerts = inject(AlertService);
  private readonly campaigns = inject(CampaignContextService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly svc = inject(CanvassingService);
  protected readonly gate = createLoadingGate();
  private readonly picker = viewChild(VolunteerPicker);

  protected readonly countOf = countOf;
  protected readonly loading = this.gate.visible;
  protected readonly loaded = this.gate.loaded;
  protected readonly checking = signal(false);
  /** How many links have been handled while they are being sent; null when nothing is being sent. */
  protected readonly sending = signal<number | null>(null);
  protected readonly showAll = signal(false);
  protected readonly step = signal<Step>('choose');

  private readonly turfs = signal<TurfListItem[]>([]);
  private readonly pairings = signal<readonly Pairing[]>([]);
  private readonly pickedTurfId = signal<string | null>(null);
  /** What happened to each link, and the turfs that got someone, once they were sent. */
  private readonly outcome = signal<{ rows: LinkRow[]; queued: number; turfIds: string[] }>({
    rows: [],
    queued: 0,
    turfIds: [],
  });

  /** The turfs someone can still be put on. A link to a turf of an archived campaign does not open. */
  private readonly openTurfs = computed(() => {
    const archived = new Set(
      this.campaigns
        .campaigns()
        .filter((c) => c.status === 'archived')
        .map((c) => c.id),
    );
    return this.turfs().filter(
      (t) => t.status !== 'retired' && t.status !== 'complete' && !archived.has(t.campaign_id ?? ''),
    );
  });

  protected readonly staffedCount = computed(() => this.openTurfs().filter((t) => t.canvassers.length > 0).length);
  protected readonly hasOpenTurfs = computed(() => this.openTurfs().length > 0);

  protected readonly rows = computed(() => {
    const active = this.activeTurf()?.id;
    return this.listed().map((turf) => ({
      turf,
      active: turf.id === active,
      chosen: this.pairings()
        .filter((p) => p.turf.id === turf.id)
        .map((p) => p.volunteer),
    }));
  });

  private readonly listed = computed(() => this.openTurfs().filter((t) => this.showAll() || t.canvassers.length === 0));

  /** The turf people are being added to: the one picked, or the first one that has nobody. */
  protected readonly activeTurf = computed<TurfListItem | null>(() => {
    const listed = this.listed();
    return listed.find((t) => t.id === this.pickedTurfId()) ?? this.empty()[0] ?? listed[0] ?? null;
  });

  private readonly empty = computed(() => {
    const taken = new Set(this.pairings().map((p) => p.turf.id));
    return this.listed().filter((t) => t.canvassers.length === 0 && !taken.has(t.id));
  });

  /** The next turf below the open one that has nobody, or else the first one above it. */
  protected readonly nextEmpty = computed<TurfListItem | null>(() => {
    const listed = this.listed();
    const at = listed.findIndex((t) => t.id === this.activeTurf()?.id);
    const others = this.empty().filter((t) => t.id !== this.activeTurf()?.id);
    return others.find((t) => listed.indexOf(t) > at) ?? others[0] ?? null;
  });

  /** For the volunteer list: which turfs each person was chosen for here. */
  protected readonly choices = computed(() => {
    const byPerson = new Map<string, { id: string; name: string }[]>();
    for (const { turf, volunteer } of this.pairings()) {
      const held = byPerson.get(volunteer.person_id) ?? [];
      byPerson.set(volunteer.person_id, [...held, { id: turf.id, name: turf.name }]);
    }
    return byPerson;
  });

  protected readonly hasChoices = computed(() => this.pairings().length > 0);
  protected readonly toSend = computed(() => this.pairings().filter((p) => reachable(p.volunteer)));

  protected readonly heading = computed(() => {
    switch (this.step()) {
      case 'choose':
        return `Assign ${countOf(this.listed().length, 'turf', 'turfs')}`;
      case 'review':
        return 'Check before sending';
      case 'sent':
        return `${countOf(this.outcome().queued, 'link', 'links')} queued to send`;
    }
  });

  protected readonly summary = computed(() => {
    const empty = this.empty().length;
    switch (this.step()) {
      case 'choose': {
        const all = this.listed().length;
        return `${formatNumber(all - empty)} of ${countOf(all, 'turf has', 'turfs have')} canvassers. ${
          this.hasChoices() ? 'The links for the people you chose are not sent yet.' : 'Choose people for each turf.'
        }`;
      }
      case 'review':
        return `Nothing is sent until you press the button. ${
          empty > 0 ? `${countOf(empty, 'turf has', 'turfs have')} nobody yet.` : 'Every turf has someone.'
        }`;
      case 'sent':
        return 'Each volunteer gets a personal link that works only for them.';
    }
  });

  protected readonly sendLabel = computed(() => {
    const done = this.sending();
    const all = this.toSend().length;
    return done === null ? `Send ${countOf(all, 'link', 'links')}` : `Sending ${done + 1} of ${all}…`;
  });

  protected readonly links = computed<LinkRow[]>(() => {
    if (this.step() === 'sent') return this.outcome().rows;
    return this.pairings().map((p) => ({
      ...this.row(p),
      how: reachable(p.volunteer) ? howReached(p.volunteer) : NO_CONTACT,
      tone: reachable(p.volunteer) ? '' : 'text-warning',
    }));
  });

  /** The turfs whose walk sheets the Print button opens. */
  protected readonly printIds = computed(() =>
    this.step() === 'sent' ? this.outcome().turfIds : this.listed().map((t) => t.id),
  );
  protected readonly printLabel = computed(
    () => `Print ${countOf(this.printIds().length, 'walk sheet', 'walk sheets')}`,
  );

  constructor() {
    const breadcrumbs = inject(BreadcrumbsService);
    const orgMode = inject(OrgModeService);
    effect(() =>
      breadcrumbs.setCrumbs([
        { label: orgMode.term('nav.canvassing'), route: '/canvassing' },
        { label: 'Assign turfs' },
      ]),
    );
    warnBeforeTabCloses(() => untracked(this.hasChoices));
  }

  public ngOnInit(): void {
    void this.load();
  }

  public canDeactivate(): boolean | Promise<boolean> {
    if (!this.hasChoices()) return true;
    const turfs = new Set(this.pairings().map((p) => p.turf.id)).size;
    return confirmDiscard(
      this.dialogs,
      `You chose ${countOf(this.choices().size, 'person', 'people')} for ${countOf(turfs, 'turf', 'turfs')}, and they are not added yet.`,
    );
  }

  protected async load(): Promise<void> {
    using _ = this.gate.begin();
    try {
      this.turfs.set(await this.svc.getTurfs());
    } catch (err) {
      this.gate.fail(loadFailureReason(err));
      if (this.loaded()) this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh the turfs. Try again.'));
    }
  }

  protected open(turf: TurfListItem): void {
    this.pickedTurfId.set(turf.id);
    this.picker()?.reveal();
  }

  protected toggle(turf: TurfListItem, volunteer: AssignableVolunteer): void {
    // Keeps this turf open: choosing its first person makes another turf the first one with nobody.
    this.pickedTurfId.set(turf.id);
    if (!this.remove(turf, volunteer)) this.pairings.update((list) => [...list, { turf, volunteer }]);
  }

  /** Returns whether the person was chosen for this turf, and so was taken off it. */
  protected remove(turf: TurfListItem, volunteer: AssignableVolunteer): boolean {
    const before = this.pairings().length;
    this.pairings.update((list) =>
      list.filter((p) => p.turf.id !== turf.id || p.volunteer.person_id !== volunteer.person_id),
    );
    return this.pairings().length < before;
  }

  /** Reads the contact details again first: someone may have added a missing email in the meantime. */
  protected async review(): Promise<void> {
    if (!this.hasChoices()) {
      this.alerts.showInfo('Add at least one person to a turf first.');
      return;
    }
    this.checking.set(true);
    try {
      const { rows } = await this.svc.getAssignableVolunteers({
        everyone: true,
        person_ids: [...this.choices().keys()],
      });
      const current = new Map(rows.map((v) => [v.person_id, v]));
      this.pairings.update((list) =>
        list.flatMap((p) => {
          const volunteer = current.get(p.volunteer.person_id);
          return volunteer ? [{ ...p, volunteer }] : [];
        }),
      );
      if (this.hasChoices()) this.step.set('review');
      else this.alerts.showInfo('The people you chose are no longer in People.');
    } catch {
      this.alerts.showError('We couldn’t check the contact details, so nothing was sent. Try again.');
    } finally {
      this.checking.set(false);
    }
  }

  protected choose(): void {
    this.step.set('choose');
  }

  /** One request per link, so one that fails does not stop the others. Failed ones stay chosen. */
  protected async send(): Promise<void> {
    const all = this.pairings();
    const links = this.toSend();
    if (links.length === 0 || this.sending() !== null) return;

    const rows = new Map<string, LinkRow>();
    const added = new Set<string>();
    let queued = 0;
    const turfIds = new Set<string>();
    for (const [index, pairing] of links.entries()) {
      this.sending.set(index);
      const { turf, volunteer } = pairing;
      const key = keyOf(pairing);
      try {
        const { sent } = await this.svc.assign({
          turf_id: turf.id,
          team_id: null,
          volunteer_person_id: volunteer.person_id,
        });
        added.add(key);
        turfIds.add(turf.id);
        const delivery = volunteerLinkDeliverySentence(sent);
        if (delivery) queued++;
        const undelivered = sent.sms_limit_reached
          ? TEXT_LIMIT_NO_EMAIL
          : 'Added, but there is no contact to send the link to.';
        rows.set(key, {
          ...this.row(pairing),
          how: delivery ?? undelivered,
          tone: delivery && !sent.sms_limit_reached ? '' : 'text-warning',
        });
      } catch (err) {
        const reason = getUserErrorMessage(err, 'We couldn’t confirm that they were added. Check the turf first.');
        rows.set(key, { ...this.row(pairing), how: `Not added. ${reason}`, tone: 'text-error' });
      }
    }
    this.sending.set(null);

    this.outcome.set({
      rows: all.map((p) => rows.get(keyOf(p)) ?? { ...this.row(p), how: NO_CONTACT, tone: 'text-warning' }),
      queued,
      turfIds: [...turfIds],
    });
    this.pairings.set(all.filter((p) => !added.has(keyOf(p))));
    this.step.set('sent');
    await this.load();
  }

  private row({ turf, volunteer }: Pairing): Pick<LinkRow, 'key' | 'name' | 'personId' | 'turf'> {
    return {
      key: `${turf.id}:${volunteer.person_id}`,
      name: volunteer.name,
      personId: volunteer.person_id,
      turf: turf.name,
    };
  }
}
