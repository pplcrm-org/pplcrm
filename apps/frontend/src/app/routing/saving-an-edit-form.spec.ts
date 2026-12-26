import { Component, signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { CampaignFormComponent } from '@experiences/campaigns/ui/campaign-form';
import { CampaignsService } from '@experiences/campaigns/services/campaigns-service';
import { CompanyForm } from '@experiences/companies/ui/company-form';
import { CompaniesService } from '@experiences/companies/services/companies-service';
import { EventFormComponent } from '@experiences/events/ui/event-form';
import { EventsFrontendService } from '@experiences/events/services/events-frontend-service';
import { HouseholdForm } from '@experiences/households/ui/household-form';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { ListForm } from '@experiences/lists/ui/list-form';
import { ListsService } from '@experiences/lists/services/lists-service';
import { PersonForm } from '@experiences/persons/ui/person-form';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { ShiftFormComponent } from '@experiences/shifts/ui/shift-form';
import { ShiftsService } from '@experiences/shifts/services/shifts-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { TaskAddComponent } from '@experiences/tasks/ui/task-add';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { TeamFormComponent } from '@experiences/teams/ui/team-form';
import { TeamsService } from '@experiences/teams/services/teams-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { GOOGLE_MAPS_LOADER } from '@uxcommon/components/map/google-maps-loader';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EventsService } from '../services/api/events-service';
import { VolunteerService } from '../services/api/volunteer-service';
import { CampaignContextService } from '../services/campaign-context.service';
import { OrgModeService } from '../services/org-mode.service';
import { ConfirmDialogService } from '../services/shared-dialog.service';
import { unsavedChangesGuard } from '../services/unsaved-changes-guard';
import { UserService } from '../services/user.service';

@Component({ template: 'other page' })
class OtherPage {}

const WHEN = {
  slug: 'north',
  start_time: '2027-08-01T18:00',
  end_time: '2027-08-01T20:00',
};

const ADDRESS_FIELDS = ['apt', 'street_num', 'street1', 'street2', 'city', 'state', 'zip', 'country'];
const PLACE = ['type', 'lat', 'lng'];

/** The pages with a form that is saved with a button and then left. The donation page has its own spec. */
const PAGES: { what: string; type: Type<unknown>; field: string; rest?: object; edit?: false; sends?: string[] }[] = [
  { what: 'team', type: TeamFormComponent, field: 'name' },
  { what: 'campaign', type: CampaignFormComponent, field: 'name' },
  { what: 'company', type: CompanyForm, field: 'name' },
  { what: 'person', type: PersonForm, field: 'first_name' },
  // The parts of an address and its place on the map mean something only together.
  {
    what: 'household',
    type: HouseholdForm,
    field: 'street1',
    sends: [...ADDRESS_FIELDS, 'formatted_address', ...PLACE],
  },
  { what: 'list', type: ListForm, field: 'name' },
  { what: 'event', type: EventFormComponent, field: 'name', rest: WHEN },
  { what: 'shift', type: ShiftFormComponent, field: 'name', rest: WHEN },
  { what: 'task', type: TaskAddComponent, field: 'name', edit: false },
];

/** Audit A15-2 and A15-3, with the real router, the real leave check and the real dialog service. */
describe('an edit form while it is being saved', () => {
  let add: ReturnType<typeof vi.fn>;
  let update: ReturnType<typeof vi.fn>;
  let remove: ReturnType<typeof vi.fn>;
  let answers: { resolve: (row: unknown) => void; reject: (reason: Error) => void }[];
  let harness: RouterTestingHarness;
  // The forms have different types, and their members are protected.
  let page: any;

  const wait = async (ms = 0): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    harness.detectChanges();
  };

  beforeEach(() => {
    answers = [];
    const pending = (): Promise<unknown> => new Promise((resolve, reject) => answers.push({ resolve, reject }));
    add = vi.fn(pending);
    update = vi.fn(pending);
    remove = vi.fn().mockResolvedValue(true);
    const none = (): Promise<{ rows: never[]; count: number }> => Promise.resolve({ rows: [], count: 0 });
    const records = {
      getById: vi.fn((id: string) =>
        Promise.resolve({
          id,
          name: 'North',
          first_name: 'Nora',
          street1: 'North Street',
          object: 'people',
          is_dynamic: true,
          volunteers: [],
          lists: [],
          slug: 'north',
          start_time: '2027-08-01T18:00:00Z',
          end_time: '2027-08-01T20:00:00Z',
        }),
      ),
      add,
      update,
      delete: remove,
      getAll: none,
      getTags: vi.fn().mockResolvedValue([]),
      getByHouseholdId: vi.fn().mockResolvedValue([]),
      getPeopleInHousehold: vi.fn().mockResolvedValue([]),
      getPeopleCount: vi.fn().mockResolvedValue(0),
      getAreas: vi.fn().mockResolvedValue([]),
      getAreaSuggestions: vi.fn().mockResolvedValue([]),
      getConsumers: vi.fn().mockResolvedValue(null),
      getTeamsForVolunteer: vi.fn().mockResolvedValue([]),
      getTicketTypes: vi.fn().mockResolvedValue([]),
      getRegistrations: vi.fn().mockResolvedValue([]),
      getShiftsForEvent: vi.fn().mockResolvedValue([]),
      getVolunteerStats: vi.fn().mockResolvedValue(null),
      getHistoryForPerson: vi.fn().mockResolvedValue([]),
      checkNameExists: vi.fn().mockResolvedValue(false),
      checkSlugUnique: vi.fn().mockResolvedValue({ unique: true }),
      lookupEnrichment: vi.fn().mockResolvedValue({}),
      count: vi.fn().mockResolvedValue(0),
      countByCompanyId: vi.fn().mockResolvedValue(0),
      getAllWithCounts: none,
      findByName: vi.fn().mockResolvedValue([]),
      refreshCount: () => 0,
      triggerRefresh: vi.fn(),
      abort: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            { path: 'other', component: OtherPage },
            ...PAGES.map(({ what, type }) => ({
              path: what,
              children: [
                { path: 'add', component: type, canDeactivate: [unsavedChangesGuard], data: { mode: 'new' } },
                { path: ':id/edit', component: type, canDeactivate: [unsavedChangesGuard], data: { mode: 'edit' } },
              ],
            })),
            { path: '**', component: OtherPage },
          ],
          withComponentInputBinding(),
        ),
        ...[
          TeamsService,
          CampaignsService,
          CompaniesService,
          PersonsService,
          HouseholdsService,
          ListsService,
          EventsFrontendService,
          EventsService,
          ShiftsService,
          VolunteerService,
          TasksService,
          TagsService,
        ].map((provide) => ({ provide, useValue: records })),
        { provide: UserService, useValue: { getUsers: vi.fn().mockResolvedValue([]) } },
        { provide: GOOGLE_MAPS_LOADER, useValue: { importLibrary: vi.fn().mockResolvedValue(true) } },
        {
          provide: SettingsService,
          useValue: {
            snapshotSignal: signal<Record<string, unknown>>({ 'organization.timezone': 'America/Toronto' }),
            load: vi.fn().mockResolvedValue({}),
          },
        },
        {
          provide: AlertService,
          useValue: { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn(), showWarn: vi.fn() },
        },
        {
          provide: CampaignContextService,
          useValue: {
            refresh: vi.fn().mockResolvedValue(undefined),
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
            activeCampaignId: () => '1',
            activeCampaign: () => ({ id: '1', name: 'Office' }),
            isArchivedContext: () => false,
            seatLabel: () => 'Ward',
            seatLabelPlural: () => 'Wards',
            subdivisionLabel: () => 'Poll',
            subdivisionLabelPlural: () => 'Polls',
          },
        },
        { provide: OrgModeService, useValue: { mode: signal('campaign'), isEnabled: () => true } },
      ],
    });
    TestBed.overrideComponent(ShiftFormComponent, {
      set: { providers: [{ provide: VolunteerService, useValue: records }] },
    });
    TestBed.overrideComponent(EventFormComponent, {
      set: { providers: [{ provide: EventsService, useValue: records }] },
    });
  });

  async function open(url: string, type: Type<unknown>): Promise<void> {
    harness = await RouterTestingHarness.create();
    page = await harness.navigateByUrl(url, type);
    await wait(5);
    // The name of a new list is asked for in the last step.
    if (page instanceof ListForm && url.endsWith('/add')) page['goto'](4);
    await wait();
  }

  function type(field: string, rest: object = {}): void {
    page.payload.update((payload: object) => ({ ...payload, ...rest, [field]: 'South' }));
    page.form[field]().markAsDirty();
    harness.detectChanges();
  }

  const button = (words: RegExp): HTMLButtonElement => {
    const buttons = [...(harness.routeNativeElement?.querySelectorAll('button') ?? [])];
    const found = buttons.find((element) => words.test(element.textContent?.trim() ?? ''));
    if (!found) throw new Error(`No button ${words}`);
    return found;
  };

  /** The button of an event is disabled until its page address was checked. */
  const press = async (words: RegExp): Promise<void> => {
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(button(words).disabled).toBe(false);
    });
    button(words).click();
    await wait();
  };

  /** The support level and the other choices about a new person are in a card beside the form. */
  const isClosed = (): boolean => {
    const parts = [...(harness.routeNativeElement?.querySelectorAll('form, pc-person-standing-draft') ?? [])];
    return parts.length > 0 && parts.every((part) => part.hasAttribute('inert'));
  };

  const leave = async (): Promise<ConfirmDialogService> => {
    const dialogs = TestBed.inject(ConfirmDialogService);
    void TestBed.inject(Router).navigateByUrl('/other');
    await wait();
    expect(dialogs.stateSignal()?.title).toBe('Leave without saving?');
    return dialogs;
  };

  describe.each(PAGES)('for a $what', ({ what, type: component, field, rest, edit, sends = [field] }) => {
    describe('that is new', () => {
      beforeEach(async () => {
        await open(`/${what}/add`, component);
        type(field, rest);
        await press(/^(Create|Save (?!& add))/);
        expect(add).toHaveBeenCalledTimes(1);
      });

      it('stores it once when "Save changes" is chosen before the answer', async () => {
        (await leave()).ok('save');
        await wait();
        expect(add).toHaveBeenCalledTimes(1);
      });

      it('stores it once when "Save changes" is chosen after the answer', async () => {
        const dialogs = await leave();
        answers.forEach(({ resolve }) => resolve({ id: '7', name: 'South', volunteers: [], lists: [] }));
        await wait(20);
        dialogs.ok('save');
        await wait();
        expect(add).toHaveBeenCalledTimes(1);
      });

      it('takes no typing during the save, and does again when the save fails', async () => {
        expect(isClosed()).toBe(true);
        answers.forEach(({ reject }) => reject(new Error('No connection')));
        await wait();
        expect(isClosed()).toBe(false);
        expect(page.payload()[field]).toBe('South');
      });
    });

    it.skipIf(edit === false)('that is stored takes no typing during the save', async () => {
      await open(`/${what}/7/edit`, component);
      expect(isClosed()).toBe(false);
      type(field);
      await press(/^Save /);
      expect(update).toHaveBeenCalledTimes(1);
      expect(isClosed()).toBe(true);
    });

    // Audit G3-3: every field was sent, so what somebody else had stored meanwhile was put back.
    it.skipIf(edit === false)(
      'that is stored sends only what was changed since it was loaded or last saved',
      async () => {
        await open(`/${what}/7/edit`, component);
        const loaded = page.payload()[field];
        const save = async (value: string): Promise<Record<string, unknown> | null> => {
          update.mockClear();
          page.payload.update((payload: object) => ({ ...payload, [field]: value }));
          const saved = page.save(() => undefined, true);
          await wait(5);
          const sent = update.mock.calls[0]?.[1] ?? null;
          answers.pop()?.resolve({ id: '7', name: 'North', volunteers: [], lists: [], ...sent });
          expect(await saved).toBe(true);
          await wait(5);
          return sent;
        };

        const first = await save('South');
        expect(Object.keys(first ?? {}).sort()).toEqual([...sends].sort());
        expect(first?.[field]).toBe('South');
        expect((await save(loaded))?.[field]).toBe(loaded);
        // Nothing changed since: Save succeeds without a request.
        expect(await save(loaded)).toBeNull();
      },
    );

    // Audit A09-4. A campaign cannot be deleted from its edit page.
    it.skipIf(edit === false || what === 'campaign')('asks nothing about changes to a deleted one', async () => {
      await open(`/${what}/7/edit`, component);
      type(field);
      button(/^Delete /).click();
      await wait(5);
      const dialogs = TestBed.inject(ConfirmDialogService);
      expect(dialogs.stateSignal()?.title).toMatch(/^Delete/);
      dialogs.ok();
      await wait(20);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(dialogs.stateSignal()).toBeNull();
      expect(TestBed.inject(Router).url).not.toContain('/edit');
    });
  });
});
