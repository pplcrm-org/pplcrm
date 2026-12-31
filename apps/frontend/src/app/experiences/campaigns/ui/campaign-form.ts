import { Component, ElementRef, OnInit, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { form, FormField, validateStandardSchema } from '@angular/forms/signals';
import { Router, RouterModule } from '@angular/router';
import { z } from 'zod';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Card as PcCard } from '@uxcommon/components/card/card';
import { DetailHeader as PcDetailHeader } from '@uxcommon/components/detail-header/detail-header';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { Icon } from '@icons/icon';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { Notice } from '@uxcommon/components/notice/notice';
import { Select as PcSelect } from '@uxcommon/components/select/select';
import { Textarea as PcTextarea } from '@uxcommon/components/textarea/textarea';
import { createLoadingGate } from '@uxcommon/loading-gate';
import {
  AddCampaignObj,
  AddCampaignType,
  CHAMBERS,
  CHAMBER_LABELS,
  JURISDICTIONS,
  JURISDICTION_IDS,
  ORG_MODE_IS_ELECTORAL,
  SEAT_AREAS_MAX,
  SEAT_TYPES,
  UpdateCampaignType,
  US_AT_LARGE_CONGRESSIONAL_STATES,
  isJurisdictionId,
  regionsForCountry,
  seatLabelFor,
  seatLabelPluralFor,
} from '../../../../../../../libs/common/src';
import type { JurisdictionId, SeatAreaSuggestionType } from '../../../../../../../libs/common/src';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { changedValues } from '../../../shared/changed-values';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { OrgModeService } from '../../../services/org-mode.service';
import { AuthService } from '../../../auth/auth-service';
import { workspaceHasFeature } from '../../../auth/workspace-access';
import { CampaignDetail, CampaignsService } from '../services/campaigns-service';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { HelpLink } from '@uxcommon/directives/help-link.directive';

/**
 * The office fields whose blank value means "not answered", plus the two dates.
 *
 * Every one of these is `nullable().optional()` in `AddCampaignObj`, and a text input or a select
 * placeholder produces an empty string rather than null when nobody has answered. Two of them
 * reject an empty string outright: `chamber` is an enum, and the dates are regex-checked. Left
 * unconverted, an unanswered chamber or a campaign with no dates makes the whole form invalid with
 * no visible field to fix, which is the silent dead end the design principles forbid.
 */
const BLANK_MEANS_UNANSWERED = [
  'startdate',
  'enddate',
  'office_region',
  'office_locality',
  'chamber',
  'seat_name',
  'seat_position',
  'seat_label_override',
  'office_title',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Empty and whitespace-only answers become null before the shared schema sees them. */
function blanksToNull(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const normalized: Record<string, unknown> = { ...raw };
  for (const key of BLANK_MEANS_UNANSWERED) {
    const value = normalized[key];
    if (typeof value === 'string' && value.trim().length === 0) normalized[key] = null;
  }
  return normalized;
}

/**
 * The shared campaign schema, reading the form's own empty strings as unanswered.
 *
 * `AddCampaignObj` is the single source of truth for what a campaign may contain, including every
 * cross-field office rule and its plain-language messages. This wrapper changes nothing about those
 * rules; it only translates the form's representation of "blank" into the schema's. Issue paths
 * pass through a Zod preprocess untouched, so each message still lands on the field it names.
 */
const CampaignFormSchema = z.preprocess(blanksToNull, AddCampaignObj);

/**
 * Where one area can elect more than one person, so a seat position is worth asking about.
 *
 * There is no flag for this on `JurisdictionSpec`, and adding one would overstate what the registry
 * knows: whether a district is multi-member is a per-state and often per-chamber fact, not a
 * property of the level of government. This list is the honest middle ground, naming the levels
 * where multi-member seats are common enough that the question earns its place on the form:
 *
 * - `us_state`: the Arizona House and the New Jersey General Assembly elect two members per
 *   district, Washington numbers positions within each legislative district, and several New
 *   England states use multi-member districts.
 * - `us_local` and `ca_municipal`: at-large council seats are frequently numbered ("Seat B").
 * - `other`: unmodelled bodies vary too much to rule it out.
 *
 * Canadian federal and provincial seats are always single-member, and every US congressional
 * district elects one representative, so the field would be noise there.
 */
const MULTI_MEMBER_JURISDICTIONS: readonly JurisdictionId[] = ['us_state', 'us_local', 'ca_municipal', 'other'];

/**
 * How many area names to show at once before typing narrows them.
 *
 * A published US state house map holds 4,874 areas. Rendering all of them is not a chooser, it is a
 * wall, so the list shows a workable number and the search box does the rest.
 */
const AREA_SUGGESTION_LIMIT = 8;

/** The box for an area name, as the template names it. */
const AREA_BOX_ID = 'campaign-area-search';

/** Saved together: these fields describe one seat, and the server checks them as one. */
const OFFICE_GROUP = [
  [
    'jurisdiction',
    'office_region',
    'office_locality',
    'chamber',
    'seat_type',
    'seat_name',
    'seat_position',
    'seat_label_override',
    'office_title',
  ],
] as const;

interface SeatArea {
  name: string;
  set_id: string | null;
  /** The area's code on that map. Two areas of one map can share a name; see `CampaignAreaInputObj`. */
  code: string | null;
}

/** The same text for the same areas, whatever order they were chosen in. */
function areasKey(areas: readonly SeatArea[]): string {
  return JSON.stringify(areas.map((area) => JSON.stringify([area.name, area.set_id, area.code])).sort());
}

/**
 * Campaigns §15 — create/edit. New campaigns are always elections: the office
 * context is permanent and created at signup, so there is never a second one.
 * Kind is immutable after creation; status changes only via archive/unarchive.
 *
 * The office card above the name/date card asks what seat the campaign is contesting, one question
 * at a time: each answer decides whether the next question is meaningful at all. A Canadian federal
 * campaign is never shown a chamber selector, a US Senate campaign is never asked to name a
 * district it does not have, and a workspace that does not run elections is not shown the card.
 */
@Component({
  selector: 'pc-campaign-form',
  imports: [
    FormField,
    Icon,
    LoadFailed,
    LoadingBlock,
    Notice,
    PcCard,
    PcDetailHeader,
    PcInput,
    PcSelect,
    PcTextarea,
    HelpLink,
    RouterModule,
  ],
  templateUrl: './campaign-form.html',
})
export class CampaignFormComponent implements OnInit {
  readonly id = input<string>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly campaignsSvc = inject(CampaignsService);
  private readonly context = inject(CampaignContextService);
  private readonly orgMode = inject(OrgModeService);
  protected readonly mapsIncluded = computed(() => workspaceHasFeature(this.auth.getUserSignal()(), 'boundaryMaps'));

  protected readonly isNew = computed(() => !this.id());
  protected readonly detail = signal<CampaignDetail | null>(null);
  /** getById is loosely typed at the crud-router boundary; read the name defensively. */
  protected readonly detailName = computed(() => {
    const name = (this.detail() as Record<string, unknown> | null)?.['name'];
    return typeof name === 'string' ? name : '';
  });
  protected readonly error = signal<string | null>(null);
  protected readonly saving = signal(false);

  /**
   * The permanent office context is edited through this same form, and it is not an election
   * campaign — its subtitle and its end-date label must not say it is. New records are always
   * elections, so only a loaded record can be the office. The detail view branches the same way.
   */
  protected readonly isOfficeContext = computed<boolean>(
    () => (this.detail() as Record<string, unknown> | null)?.['kind'] === 'office',
  );

  protected readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    // Full trail from the root down, matching /workspace/campaigns/:id/edit segment for segment.
    const workspace: PcBreadcrumb = { label: 'Workspace', route: '/workspace' };
    const campaigns: PcBreadcrumb = { label: 'Campaigns', route: '/workspace/campaigns' };
    const id = this.id();
    if (id) {
      return [
        workspace,
        campaigns,
        { label: this.detailName() || 'Campaign', route: ['/workspace/campaigns', id] },
        { label: 'Edit' },
      ];
    }
    return [workspace, campaigns, { label: 'New campaign' }];
  });

  protected readonly payload = signal({
    name: '',
    description: '',
    notes: '',
    kind: 'election' as const,
    startdate: '',
    enddate: '',
    jurisdiction: 'other' as JurisdictionId,
    office_region: '',
    office_locality: '',
    chamber: '',
    seat_type: 'district',
    seat_name: '',
    seat_position: '',
    seat_label_override: '',
    office_title: '',
  });

  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, () => CampaignFormSchema);
  });

  /** The areas this campaign represents (see below). `set_id` is the map a name came from, null when typed. */
  protected readonly seatAreas = signal<SeatArea[]>([]);
  /** The campaign as loaded or last saved, without its areas. A save sends the differences. */
  private stored: UpdateCampaignType | null = null;
  /** The areas as last read or saved; they are chosen in a list of their own, not in the form. */
  private readonly savedAreas = signal<readonly SeatArea[]>([]);
  protected readonly unsavedChanges = injectUnsavedChanges(
    this.form,
    this.payload,
    computed(() => {
      // Until the stored areas are read, a save leaves them out, so there is nothing to save.
      if (!this.isNew() && !this.areasLoaded()) return [];
      const changed = areasKey(this.seatAreas()) !== areasKey(this.savedAreas());
      return changed || this.areaNotAdded() ? ['represented areas'] : [];
    }),
  );

  /** Every jurisdiction the picker offers, each with the one sentence that explains it. */
  protected readonly jurisdictionOptions = JURISDICTION_IDS.map((id) => JURISDICTIONS[id]);
  protected readonly seatTypeOptions = SEAT_TYPES;
  protected readonly chamberOptions = CHAMBERS;
  protected readonly chamberLabels = CHAMBER_LABELS;

  /** A church, charity or advocacy workspace contests no seat, so it is never asked about one. */
  protected readonly isElectoral = computed<boolean>(() => ORG_MODE_IS_ELECTORAL[this.orgMode.mode()]);

  protected readonly jurisdiction = computed<JurisdictionId>(() => this.payload().jurisdiction);
  protected readonly spec = computed(() => JURISDICTIONS[this.jurisdiction()]);
  protected readonly region = computed(() => this.payload().office_region || null);
  protected readonly isAtLarge = computed(() => this.payload().seat_type === 'at_large');

  /** The list this jurisdiction's region picker offers: provinces, states, or nothing. */
  protected readonly regionOptions = computed(() => regionsForCountry(this.spec().country));
  /** 'province or territory' or 'state', so every message names what the picker actually holds. */
  protected readonly regionTerm = computed(() => (this.spec().country === 'CA' ? 'province or territory' : 'state'));

  /** The jurisdiction's own word for a seat area, following the override as it is typed. */
  protected readonly seatWord = computed(() =>
    seatLabelFor(this.jurisdiction(), this.region(), this.payload().seat_label_override || null),
  );
  protected readonly seatWordLower = computed(() => this.seatWord().toLowerCase());

  /** Which further questions this jurisdiction makes meaningful. */
  protected readonly showRegion = computed(() => this.spec().requiresRegion && this.regionOptions().length > 0);
  protected readonly showLocality = computed(() => this.spec().requiresLocality);
  /** Only a district seat sits in a chamber; a statewide office (governor) is asked no chamber. */
  protected readonly showChamber = computed(() => this.spec().usesChamber && !this.isAtLarge());
  protected readonly showSeatType = computed(() => this.spec().supportsAtLarge);
  protected readonly showSeatName = computed(() => !this.isAtLarge());

  // ── The areas this campaign represents ────────────────────────────────────────────────────────
  //
  // Separate from the seat's name on purpose, and the two are different answers for a municipal
  // candidate: someone running in Ward 12 is still a City of Toronto candidate, so the receipt says
  // the city and the areas say the ward. Several areas because one seat can be elected by several —
  // a regional councillor by two wards — and a door in any of them is in their territory.

  /** Names offered by whichever map covers this office. Empty is ordinary: most wards have no map. */
  protected readonly areaSuggestions = signal<SeatAreaSuggestionType[]>([]);
  protected readonly loadingAreaSuggestions = signal(false);

  /**
   * Whether the areas already stored for this campaign were actually read back.
   *
   * A save sends the whole list and the server replaces the stored rows with exactly what it is
   * sent, so an empty list means "this campaign represents no areas". Until the stored list has
   * arrived, this form does not know what the campaign represents, and sending its empty starting
   * list would delete every area the campaign has. False therefore means "say nothing about areas
   * in the next save" — the field is optional in the API and omitting it leaves the stored rows
   * untouched. A brand-new campaign has nothing to read, so it starts out free to send the list.
   */
  private readonly areasLoaded = signal(false);

  /** The campaign a "new" form has already created, so that saving it again changes that campaign. */
  private createdId: string | undefined;

  /** True when reading the stored areas failed, which the areas block says out loud. */
  protected readonly areasLoadFailed = signal(false);

  /**
   * Everything the suggestion request actually varies by, as one comparable string.
   *
   * The request filters `boundary_sets` by jurisdiction, region and chamber, and is skipped
   * entirely for a non-electoral workspace or an at-large seat. Composing exactly those into a
   * computed means the effect below re-runs only when the answer could differ: signal-forms
   * replaces the whole payload object on every keystroke, so an effect reading the payload directly
   * would fire one request per typed character in any field of the form.
   */
  private readonly areaSuggestionKey = computed(() => {
    const raw = this.payload();
    const chamber = raw.chamber === 'upper' || raw.chamber === 'lower' ? raw.chamber : '';
    return [
      this.isElectoral() ? 'electoral' : 'not-electoral',
      raw.jurisdiction,
      raw.office_region.trim(),
      chamber,
      raw.seat_type,
    ].join('|');
  });

  /**
   * Which suggestion request is the current one. A slower earlier request must not overwrite a
   * later one's answer: the office can change while a request is in flight, and the responses can
   * come back in either order.
   */
  private areaSuggestionRequestId = 0;

  /** The office the suggestions on screen were asked for, so an unchanged one is not asked twice. */
  private lastAreaSuggestionKey: string | null = null;

  /** What has been typed into the add-an-area box, wrapped so pc-input can bind to it. */
  protected readonly areaDraft = signal({ name: '' });
  protected readonly areaDraftForm = form(this.areaDraft, () => {
    // No rules: any text is a valid area name. The list this feeds is validated when the form saves.
  });

  /** Areas already chosen, lower-cased, so a suggestion cannot be offered or added twice. */
  private readonly chosenAreaKeys = computed(() => new Set(this.seatAreas().map((a) => a.name.toLowerCase())));

  /**
   * Suggestions still worth showing: not already chosen, and matching what has been typed.
   *
   * Capped because a US state house map holds 4,874 areas and a list that long is not a chooser.
   * Typing narrows it; the cap only decides how many are shown before you do.
   */
  protected readonly visibleAreaSuggestions = computed<SeatAreaSuggestionType[]>(() => {
    const typed = this.areaDraft().name.trim().toLowerCase();
    const chosen = this.chosenAreaKeys();
    return this.areaSuggestions()
      .filter((s) => !chosen.has(s.name.toLowerCase()) && (typed === '' || s.name.toLowerCase().includes(typed)))
      .slice(0, AREA_SUGGESTION_LIMIT);
  });

  /** The names more than one suggestion has, lower-cased. Their buttons show the code as well. */
  private readonly repeatedAreaNames = computed(() => {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const { name } of this.areaSuggestions()) {
      const key = name.toLowerCase();
      if (seen.has(key)) repeated.add(key);
      seen.add(key);
    }
    return repeated;
  });

  /** True when what has been typed is not among the suggestions, so "add it anyway" is the answer. */
  protected readonly canAddTypedArea = computed<boolean>(() => {
    const typed = this.areaDraft().name.trim();
    if (typed === '') return false;
    return !this.chosenAreaKeys().has(typed.toLowerCase());
  });

  protected readonly atAreaLimit = computed(() => this.seatAreas().length >= SEAT_AREAS_MAX);

  /** The area name still in the box, typed and not added. Empty when the box is not on the page. */
  private readonly areaNotAdded = computed<string>(() => {
    const boxShown = this.isElectoral() && this.showSeatName() && !this.areasLoadFailed() && !this.atAreaLimit();
    return boxShown && this.canAddTypedArea() ? this.areaDraft().name.trim() : '';
  });

  /** The word for one area at this level of government, pluralised once several are chosen. */
  protected readonly areaSectionLabel = computed(() => {
    const word = seatLabelPluralFor(this.jurisdiction(), this.region(), this.payload().seat_label_override || null);
    return `Which ${word.toLowerCase()} does this campaign represent?`;
  });
  protected readonly showSeatPosition = computed(() => MULTI_MEMBER_JURISDICTIONS.includes(this.jurisdiction()));
  protected readonly officeTitles = computed(() => this.spec().officeTitles);
  /**
   * Example shown in the empty office-title input: the jurisdiction's own first title, so a US
   * local race is not shown "MP". Every registry entry lists at least one title today; 'Candidate'
   * is the neutral word if one ever lists none.
   */
  protected readonly officeTitlePlaceholder = computed(() => this.officeTitles()[0] ?? 'Candidate');

  /** The area an at-large seat actually covers, stated back so "at large" is never abstract. */
  protected readonly atLargeArea = computed(() => {
    const locality = this.payload().office_locality.trim();
    if (locality) return locality;
    const code = this.region();
    const named = code ? this.regionOptions().find((r) => r.code === code)?.name : undefined;
    return named ?? 'the whole area';
  });

  /**
   * True for the six states that elect their single member of the House of Representatives
   * statewide. Saying so where the choice is made saves an Alaska or Wyoming campaign from hunting
   * for a district number that does not exist.
   */
  protected readonly isSingleDistrictState = computed(() => {
    const code = this.region();
    return (
      this.jurisdiction() === 'us_federal' &&
      code != null &&
      (US_AT_LARGE_CONGRESSIONAL_STATES as readonly string[]).includes(code)
    );
  });

  constructor() {
    // Changing the level of government invalidates the answers that only made sense at the old one.
    // Left in place they would fail validation on a field that is no longer rendered, which reads to
    // the user as a Save button that does nothing.
    effect(() => {
      const jurisdiction = this.jurisdiction();
      const atLarge = this.isAtLarge();
      untracked(() => this.dropAnswersThatNoLongerApply(jurisdiction, atLarge));
    });

    // Which map covers this office depends on the jurisdiction, the region and the chamber, so the
    // suggestions are re-read whenever one of those changes and at no other time. The key computed
    // holds exactly those answers, and comparing it against the last one it ran for keeps a payload
    // rewrite that changed nothing relevant — every keystroke in any field replaces the payload
    // object — from firing a request. The request itself is untracked so its own signal writes do
    // not re-run this effect.
    effect(() => {
      const key = this.areaSuggestionKey();
      if (key === this.lastAreaSuggestionKey) return;
      this.lastAreaSuggestionKey = key;
      untracked(() => void this.loadAreaSuggestions());
    });
  }

  public ngOnInit(): void {
    void this.loadCampaign();
  }

  public canDeactivate(): Promise<boolean> {
    // stayPut: the router is already navigating away, so the guard-time save must not navigate.
    return this.unsavedChanges.confirmDiscardIfDirty(this.detailName() || 'this campaign', () =>
      this.save(undefined, true),
    );
  }

  /** Fills the office title from the jurisdiction's own list; the field stays free text. */
  protected useOfficeTitle(title: string): void {
    this.payload.update((p) => ({ ...p, office_title: title }));
    // Setting the value does not mark the field as changed, so Save stayed off and leaving lost it.
    this.form.office_title().markAsDirty();
  }

  protected async save(done?: (() => void) | Event, stayPut = false): Promise<boolean> {
    if (done instanceof Event) done.preventDefault();
    if (this.saving()) return false;

    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }
    // The box also searches the map, so half a name may be in it. The person decides, not the save.
    const notAdded = this.areaNotAdded();
    if (notAdded) {
      this.alerts.showError(`“${notAdded}” is typed but not added. Choose Add “${notAdded}”, or clear the box.`);
      this.host.nativeElement.querySelector<HTMLInputElement>(`input#${AREA_BOX_ID}`)?.focus();
      return false;
    }

    const raw = this.payload();
    const existingId = this.id() ?? this.createdId;
    this.saving.set(true);
    this.error.set(null);

    try {
      if (!existingId) {
        const payload: AddCampaignType = {
          name: raw.name.trim(),
          description: raw.description.trim() || null,
          notes: raw.notes.trim() || null,
          kind: 'election',
          startdate: raw.startdate || null,
          enddate: raw.enddate || null,
          // A campaign being created has no stored areas to read, so the list on screen is the
          // whole truth and is always safe to send.
          ...this.officeFields(true),
        };
        const result: CampaignDetail = await this.campaignsSvc.add(payload);
        const createdId = (result as Record<string, unknown> | null)?.['id'];
        this.createdId = createdId == null ? undefined : String(createdId);
        this.campaignsSvc.triggerRefresh();
        this.detail.set(result);
        this.form().reset();
        this.rememberStored();
        this.savedAreas.set(this.seatAreas());
        await this.refreshCampaignContext();
        this.alerts.showSuccess('Campaign created');
        if (typeof done === 'function') done();
        else if (!stayPut) await this.router.navigate(['/workspace/campaigns']);
      } else {
        const payload: UpdateCampaignType = {
          ...this.generalFields(),
          // A workspace that runs no elections never sees the office card, so it has no answers to
          // send. Sending the form's defaults instead would overwrite what is already stored.
          //
          // The areas ride along only once the stored ones have been read back. Until then the
          // list on screen is not this campaign's answer, and sending it would replace the stored
          // areas with it. Once it has been read, the list is sent even when it is empty, because
          // an emptied list is a real answer: the user removed every area. A form that created the
          // campaign itself has always known its areas.
          ...(this.isElectoral() ? this.officeFields(this.isNew() || this.areasLoaded()) : {}),
        };
        const stored = this.stored && { ...this.stored, seat_areas: [...this.savedAreas()] };
        const changes = changedValues(stored, payload, OFFICE_GROUP);
        // With nothing to store, Save only closes the page.
        if (Object.keys(changes).length === 0) {
          this.form().reset();
        } else {
          const result = await this.campaignsSvc.update(existingId, changes);
          this.campaignsSvc.triggerRefresh();
          this.detail.set(result);
          this.savedAreas.set(this.seatAreas());
          this.setForm(result);
          this.form().reset();
          await this.refreshCampaignContext();
          this.alerts.showSuccess('Campaign updated');
        }
        if (typeof done === 'function') done();
        else if (!stayPut) await this.router.navigate(['/workspace/campaigns', existingId]);
      }
      return true;
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t save the campaign. Try again.');
      this.error.set(message);
      this.alerts.showError(message);
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * Read the campaign list again, so the switcher and the labels show the saved campaign.
   *
   * The campaign is already stored by then, so a failure must not be reported as a failed save. The
   * app-wide error message reports it, and the list is read again the next time the app is opened.
   */
  private async refreshCampaignContext(): Promise<void> {
    try {
      await this.context.refresh();
    } catch {
      // Reported by the app-wide error message; see above.
    }
  }

  private rememberStored(): void {
    this.stored = { ...this.generalFields(), ...this.officeFields(false) };
  }

  /** The fields of the name card as an update takes them. */
  private generalFields(): UpdateCampaignType {
    const raw = this.payload();
    return {
      name: raw.name.trim() || undefined,
      description: raw.description.trim() || null,
      notes: raw.notes.trim() || null,
      startdate: raw.startdate || null,
      enddate: raw.enddate || null,
    };
  }

  /**
   * The nine office fields as the API takes them.
   *
   * A new campaign always sends them: in a workspace that runs no elections the untouched values
   * are `other` and `district`, which is exactly what the database would default to anyway.
   */
  /** Add an area, either chosen from a map (with its set) or typed by hand (without one). */
  protected addArea(name: string, setId: string | null, code: string | null = null): void {
    const trimmed = name.trim();
    if (trimmed === '' || this.atAreaLimit()) return;
    if (this.chosenAreaKeys().has(trimmed.toLowerCase())) return;
    this.seatAreas.update((areas) => [...areas, { name: trimmed, set_id: setId, code }]);
    this.areaDraft.set({ name: '' });
  }

  /** Add exactly what was typed, for an area no map offers — the ordinary case for a ward. */
  protected addTypedArea(): void {
    this.addArea(this.areaDraft().name, null);
  }

  /** What a suggestion's button says: the name, and the code when another suggestion has the same name. */
  protected suggestionLabel(suggestion: SeatAreaSuggestionType): string {
    const repeated = suggestion.code !== null && this.repeatedAreaNames().has(suggestion.name.toLowerCase());
    return repeated ? `${suggestion.name} (${suggestion.code})` : suggestion.name;
  }

  protected removeArea(name: string): void {
    const key = name.toLowerCase();
    this.seatAreas.update((areas) => areas.filter((area) => area.name.toLowerCase() !== key));
  }

  /**
   * Load the names this office's map offers, whenever the office changes.
   *
   * Failure is deliberately quiet: suggestions are a convenience, and a campaign is still perfectly
   * describable by typing the area name. Showing an error for a failed convenience would suggest
   * the form is broken when it is not.
   */
  protected async loadAreaSuggestions(): Promise<void> {
    // Claiming the next number here makes every request already in flight stale, so a slow answer
    // for the old office can never land on top of the new one's.
    const requestId = ++this.areaSuggestionRequestId;
    if (!this.isElectoral() || this.isAtLarge()) {
      this.areaSuggestions.set([]);
      this.loadingAreaSuggestions.set(false);
      return;
    }
    this.loadingAreaSuggestions.set(true);
    try {
      const raw = this.payload();
      const suggestions = await this.campaignsSvc.getAreaSuggestions({
        jurisdiction: raw.jurisdiction,
        office_region: raw.office_region.trim() || null,
        chamber: raw.chamber === 'upper' || raw.chamber === 'lower' ? raw.chamber : null,
      });
      if (requestId === this.areaSuggestionRequestId) this.areaSuggestions.set(suggestions);
    } catch {
      if (requestId === this.areaSuggestionRequestId) this.areaSuggestions.set([]);
    } finally {
      if (requestId === this.areaSuggestionRequestId) this.loadingAreaSuggestions.set(false);
    }
  }

  /**
   * @param includeAreas Whether to state the campaign's areas at all. Omitting `seat_areas` is the
   *   API's "leave the stored areas alone"; sending it replaces them with exactly what is sent.
   */
  private officeFields(
    includeAreas: boolean,
  ): Pick<
    AddCampaignType,
    | 'jurisdiction'
    | 'office_region'
    | 'office_locality'
    | 'chamber'
    | 'seat_type'
    | 'seat_name'
    | 'seat_position'
    | 'seat_label_override'
    | 'office_title'
    | 'seat_areas'
  > {
    const raw = this.payload();
    const atLarge = raw.seat_type === 'at_large';
    return {
      jurisdiction: raw.jurisdiction,
      office_region: raw.office_region.trim() || null,
      office_locality: raw.office_locality.trim() || null,
      chamber: raw.chamber === 'upper' || raw.chamber === 'lower' ? raw.chamber : null,
      seat_type: atLarge ? 'at_large' : 'district',
      seat_name: raw.seat_name.trim() || null,
      seat_position: raw.seat_position.trim() || null,
      seat_label_override: raw.seat_label_override.trim() || null,
      office_title: raw.office_title.trim() || null,
      // An at-large office is elected across the whole city or state, so it represents no one area
      // and sends an empty list — which clears any areas left behind by an earlier district answer.
      ...(includeAreas
        ? {
            seat_areas: atLarge ? [] : [...this.seatAreas()],
          }
        : {}),
    };
  }

  /** Clears answers the current jurisdiction and seat type no longer ask for. */
  private dropAnswersThatNoLongerApply(jurisdiction: JurisdictionId, atLarge: boolean): void {
    const spec = JURISDICTIONS[jurisdiction];
    this.payload.update((p) => {
      const next = { ...p };
      if (!spec.requiresRegion || regionsForCountry(spec.country).length === 0) next.office_region = '';
      if (!spec.requiresLocality) next.office_locality = '';
      // At large also drops the chamber: a statewide office sits in no chamber, and the schema
      // refuses the combination.
      if (!spec.usesChamber || atLarge) next.chamber = '';
      if (!spec.supportsAtLarge) next.seat_type = 'district';
      if (!MULTI_MEMBER_JURISDICTIONS.includes(jurisdiction)) next.seat_position = '';
      if (atLarge && spec.supportsAtLarge) next.seat_name = '';
      return next;
    });
  }

  protected async loadCampaign(): Promise<void> {
    if (this.isNew()) return;
    this.error.set(null);
    using _ = this._loading.begin();
    try {
      const campaign = await this.campaignsSvc.getById(this.id()!);
      this.detail.set(campaign);
      this.setForm(campaign);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t load the campaign. Refresh the page to try again.');
      this.error.set(message);
      this.alerts.showError(message);
    }
  }

  private setForm(campaign: CampaignDetail | null) {
    if (!campaign) return;
    const c = campaign as Record<string, unknown>;
    const jurisdiction = c['jurisdiction'];
    const seatType = c['seat_type'];
    const chamber = c['chamber'];
    this.payload.set({
      name: this.text(c, 'name'),
      description: this.text(c, 'description'),
      notes: this.text(c, 'notes'),
      kind: 'election',
      startdate: this.text(c, 'startdate'),
      enddate: this.text(c, 'enddate'),
      jurisdiction: isJurisdictionId(jurisdiction) ? jurisdiction : 'other',
      office_region: this.text(c, 'office_region'),
      office_locality: this.text(c, 'office_locality'),
      chamber: chamber === 'upper' || chamber === 'lower' ? chamber : '',
      seat_type: seatType === 'at_large' ? 'at_large' : 'district',
      seat_name: this.text(c, 'seat_name'),
      seat_position: this.text(c, 'seat_position'),
      seat_label_override: this.text(c, 'seat_label_override'),
      office_title: this.text(c, 'office_title'),
    });
    // Before the values are remembered: an answer that is dropped here was not changed by the user.
    this.dropAnswersThatNoLongerApply(this.jurisdiction(), this.isAtLarge());
    this.rememberStored();

    // The areas live in their own table, so they are fetched rather than read off the campaign row.
    const id = c['id'];
    if (id != null) this.loadSeatAreas(String(id));
  }

  /**
   * Read back the areas this campaign already represents.
   *
   * Failure is not quiet, because it is not cosmetic. The list is what a save replaces the stored
   * areas with, so a form that failed to read them does not know what they are: it says so, stops
   * offering to edit them, and stops claiming anything about them when it saves.
   */
  private loadSeatAreas(campaignId: string): void {
    this.areasLoaded.set(false);
    this.areasLoadFailed.set(false);
    void this.campaignsSvc
      .getAreas(campaignId)
      .then((areas) => {
        const stored = areas.map(({ name, set_id, code }) => ({ name, set_id, code }));
        this.seatAreas.set(stored);
        this.savedAreas.set(stored);
        this.areasLoaded.set(true);
      })
      .catch(() => {
        this.areasLoadFailed.set(true);
        this.alerts.showError('We couldn’t read the areas this campaign represents. Saving will leave them unchanged.');
      });
  }

  /** Try the areas read again, for the "Try again" button the failure message offers. */
  protected retryLoadSeatAreas(): void {
    const id = this.id();
    if (id) this.loadSeatAreas(id);
  }

  private text(source: Record<string, unknown>, key: string): string {
    const value = source[key];
    return typeof value === 'string' ? value : '';
  }
}
