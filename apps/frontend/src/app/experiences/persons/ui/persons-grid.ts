import type { GridRow } from '../../../shared/components/datagrid/types';
import { Component, inject, input, OnInit, output, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { type BoundaryAreaColumnType, type CustomField, customFieldKey, withCustomFieldFilters } from '@common';
import { DataGrid } from '@frontend/shared/components/datagrid/datagrid';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { DataGridUtilsService } from '@frontend/shared/components/datagrid/services/utils.service';
import { GrainTabs } from '@frontend/shared/components/grain-tabs/grain-tabs';
import { Icon } from '@icons/icon';
import {
  PEOPLE_FILTER_FIELDS,
  SUPPORT_LEVEL_LABELS,
  UpdatePersonsObj,
  UpdatePersonsType,
  VOTING_STATUS_LABELS,
} from '../../../../../../../libs/common/src';

import type { CellParams, ColumnDef as ColDef } from '@frontend/shared/components/datagrid/grid-defaults';
import { SECONDARY_CELL_CLASS } from '@frontend/shared/components/datagrid/grid-defaults';

import {
  DATA_GRID_CONFIG,
  DEFAULT_DATA_GRID_CONFIG,
  deleteConfirmTitleFor,
  deleteSuccessMessageFor,
  provideDataGridConfig,
} from '@frontend/shared/components/datagrid/datagrid.tokens';
import { AuthService } from '../../../auth/auth-service';
import { areaFilterNote } from '../../../auth/workspace-access';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { avatarStatusOf } from '@uxcommon/components/user-avatar/user-avatar';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { keepSetup } from '../../../layout/setup-return-bar';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { PartialBulkError } from '../../../services/api/api-error';
import { AreaColumnsService } from '../../../services/area-columns.service';
import { CustomFieldsService } from '../../../services/custom-fields.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { seatStatusShortLabelFor } from '../../households/services/household-areas';
import { injectListMemberActions } from '../../lists/services/list-member-actions';
import { AddToListDialog } from '../../lists/ui/add-to-list-dialog';
import { DATA_TYPE, PersonsService } from '../services/persons-service';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { customFieldDisplay } from '../services/custom-field-display';
import { supportDotClass } from './support-level-tone';

/** The fixed columns filled by matching a household's position with the maps. */
const AREA_FIELDS = ['electoral_area', 'any_electoral_area', 'seat_status'];

@Component({
  selector: 'pc-persons-grid',
  imports: [LoadingBlock, AddToListDialog, DataGrid, GrainTabs, Icon, ModalShell],
  templateUrl: './persons-grid.html',
  host: { class: 'block h-full' },
  providers: [
    { provide: AbstractAPIService, useExisting: PersonsService },
    provideDataGridConfig({
      recordKind: 'persons',
      messages: {
        exportEntity: 'persons',
        exportFileName: 'persons-export.csv',
        entityNoun: 'person',
        entityNounPlural: 'people',
      },
    }),
  ],
})
export class PersonsGrid implements OnInit {
  private readonly utils = inject(DataGridUtilsService);
  private readonly tagOptionsSvc = inject(TagOptionsService);
  private readonly router = inject(Router);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly alertSvc = inject(AlertService);
  public readonly _loading = createLoadingGate();
  private readonly config = inject(DATA_GRID_CONFIG, { optional: true }) ?? DEFAULT_DATA_GRID_CONFIG;
  private readonly personsService = inject(PersonsService);
  private readonly campaignCtx = inject(CampaignContextService);
  private readonly auth = inject(AuthService);
  private readonly areaColumnsSvc = inject(AreaColumnsService);
  private readonly dates = inject(DateFormatService);

  private readonly grid = viewChild<DataGrid<DATA_TYPE, UpdatePersonsType>>('grid');
  private readonly grainTabs = viewChild(GrainTabs);
  private readonly confirmAddressEditDlg = viewChild.required<ModalShell>('confirmAddressEdit');

  public readonly onConfirmDeleteBind = (selected: GridRow[]) => this.confirmDelete(selected);

  /** The grid loads its rows again: read the grain-tab totals again too. */
  protected reloadTotals(): void {
    this.grainTabs()?.reloadCounts();
  }

  public inline = input<boolean>(false);
  private readonly customFieldsSvc = inject(CustomFieldsService);
  /** The columns the page can filter on. The organization's own fields are added before the grid is created. */
  protected filterFields = PEOPLE_FILTER_FIELDS;

  /**
   * Flipped once the campaign context and the workspace's boundary maps have answered, which is
   * when the column list is final. The grid copies its column definitions once when it is created,
   * so it must not be created before then. Matches the households grid.
   */
  protected readonly columnsReady = signal(false);

  private addressChangeModalId: string | null = null;
  private tagOptionValues: string[] = [];
  private issueOptionValues: string[] = [];

  protected col: ColDef[] = [
    {
      // Combined identity column: the door that opens the record. Non-editable and
      // non-hidable; first/last name remain separately editable to its right.
      field: 'name',
      exportParts: ['first_name', 'last_name'],
      headerName: 'Name',
      editable: false,
      doorColumn: true,
      initials: true,
      avatarStatus: avatarStatusOf,
      noHide: true,
      width: 220,
      minWidth: 160,
      valueGetter: (params: CellParams) => {
        const data = params?.data as Record<string, unknown> | undefined;
        if (!data) return '';
        return [data['first_name'], data['last_name']]
          .filter((p) => typeof p === 'string' && p.trim().length)
          .join(' ')
          .trim();
      },
    },
    { field: 'first_name', headerName: 'First name', editable: true, hide: true },
    { field: 'last_name', headerName: 'Last name', editable: true, hide: true },
    {
      field: 'address',
      exportParts: ['street_num', 'apt', 'street1', 'street2', 'city', 'state', 'zip', 'country'],
      headerName: 'Address',
      editable: false,
      // Not a grow column — a narrow address just wraps to a second line, which reads fine.
      width: 200,
      minWidth: 160,
      onCellClicked: this.onAddressCellClicked.bind(this),
      onCellDoubleClicked: this.confirmOpenEditOnDoubleClick.bind(this),
      isCellInteractive: (row: GridRow) => !row['household_is_placeholder'],
      valueGetter: (params: CellParams) => {
        const data = params?.data;
        if (!data) return '';
        const parts: string[] = [];
        const streetParts = [
          data['apt'] ? `Apt ${data['apt']}` : null,
          data['street_num'],
          data['street1'],
          data['street2'],
        ].filter(Boolean);
        // Keep the grid cell compact: street + city only. State/zip/country live on the
        // person and household views, not in this at-a-glance column.
        if (streetParts.length) parts.push(streetParts.join(' ').trim());
        if (data['city']) parts.push(String(data['city']).trim());
        // §2: empty address renders as "—" (the grid cell falls back on ''); an
        // unassigned household is surfaced as a guided empty state on the person view, not here.
        return parts.join(', ').trim();
      },
    },
    // Email grows to fill leftover width when no notes/description column is visible (address
    // is intentionally a fixed, wrapping column). Notes/description still win when shown.
    { field: 'email', headerName: 'Email', editable: true, flex: true, width: 220, minWidth: 180 },
    { field: 'mobile', headerName: 'Mobile', editable: true, width: 140 },
    {
      // Campaign-scoped facts for the ACTIVE context (§15); blank = Unknown.
      // Edited on the person page, not inline — they live in campaign_person_facts, not on persons.
      field: 'support_level',
      headerName: 'Support level',
      editable: false,
      dot: supportDotClass,
      width: 150,
      valueFormatter: (params: CellParams) =>
        SUPPORT_LEVEL_LABELS[params.value as keyof typeof SUPPORT_LEVEL_LABELS] ?? '',
    },
    {
      field: 'voting_status',
      headerName: 'Voting status',
      editable: false,
      hide: true,
      width: 150,
      valueFormatter: (params: CellParams) =>
        VOTING_STATUS_LABELS[params.value as keyof typeof VOTING_STATUS_LABELS] ?? '',
    },
    {
      field: 'tags',
      width: 140,
      headerName: 'Tags',
      editable: true,
      tagColumn: true,
      cellDataType: 'object',
      cellRendererParams: {
        type: 'persons',
        obj: UpdatePersonsObj,
        service: this.personsService,
        tagType: 'tag',
      },
      cellEditorParams: () => ({ values: this.tagOptionValues, multiple: true }),
      equals: (tagsA: unknown, tagsB: unknown) =>
        this.utils.tagArrayEquals(this.utils.normalizeTagSelection(tagsA), this.utils.normalizeTagSelection(tagsB)) ===
        0,
      valueFormatter: (params: CellParams) => this.utils.tagsToString(this.utils.normalizeTagSelection(params.value)),
      comparator: (tagsA: unknown, tagsB: unknown) =>
        this.utils.tagArrayEquals(this.utils.normalizeTagSelection(tagsA), this.utils.normalizeTagSelection(tagsB)),
    },
    {
      field: 'issues',
      hide: true,
      headerName: 'Issues',
      editable: true,
      tagColumn: true,
      cellDataType: 'object',
      cellRendererParams: {
        type: 'persons',
        obj: UpdatePersonsObj,
        service: this.personsService,
        tagType: 'issue',
      },
      cellEditorParams: () => ({ values: this.issueOptionValues, multiple: true }),
      equals: (tagsA: unknown, tagsB: unknown) =>
        this.utils.tagArrayEquals(this.utils.normalizeTagSelection(tagsA), this.utils.normalizeTagSelection(tagsB)) ===
        0,
      valueFormatter: (params: CellParams) => this.utils.tagsToString(this.utils.normalizeTagSelection(params.value)),
      comparator: (tagsA: unknown, tagsB: unknown) =>
        this.utils.tagArrayEquals(this.utils.normalizeTagSelection(tagsA), this.utils.normalizeTagSelection(tagsB)),
    },
    { field: 'company_name', headerName: 'Company', editable: false, hide: true },
    // Where this person lives on the campaign's OWN map, read off their household. Hidden by
    // default: the District column below already names this area along with every other boundary
    // the door falls in. Headed with the campaign's own word for its areas by applyAreaLabels, and
    // available from the column chooser whenever one level alone is what you want to sort by.
    {
      // Placeholder only: applyAreaLabels always overwrites it before the grid is created, and
      // seatLabel() always resolves ("District" via the 'other' spec at worst).
      field: 'electoral_area',
      headerName: 'Electoral area',
      editable: false,
      hide: true,
      minWidth: 140,
    },
    // Every area the person's household is in, from every map, joined into one cell — the "District"
    // column, and the one electoral column shown by default. It is also what a `contains` filter
    // searches. `applyAreaColumns` unhides it once the workspace holds a boundary map to fill it.
    {
      field: 'any_electoral_area',
      headerName: 'All boundaries',
      editable: false,
      hide: true,
      minWidth: 220,
    },
    // Whether this person's household is in the campaign's own territory. Comes from the household,
    // so a person with no address, or one not yet placed on the map, reads as blank rather than
    // "no". Hidden by default: the District column above names the riding outright, and a second
    // column repeating "Yes / No, another area" only restates it. Still available in the column
    // chooser, where it is the fastest way to sort your own doors to the top.
    {
      field: 'seat_status',
      headerName: 'In your seat',
      editable: false,
      hide: true,
      minWidth: 150,
      valueFormatter: (params: CellParams) => seatStatusShortLabelFor(params.value as string | null | undefined),
    },
    {
      field: 'home_phone',
      headerName: 'Home phone',
      editable: true,
      hide: true,
    },
    {
      field: 'street_num',
      headerName: 'Street number',
      editable: false,
      hide: true,
      onCellDoubleClicked: this.confirmOpenEditOnDoubleClick.bind(this),
    },
    {
      field: 'apt',
      headerName: 'Apt',
      editable: false,
      hide: true,
      onCellDoubleClicked: this.confirmOpenEditOnDoubleClick.bind(this),
    },
    {
      field: 'street1',
      headerName: 'Street 1',
      editable: false,
      hide: true,
      onCellDoubleClicked: this.confirmOpenEditOnDoubleClick.bind(this),
    },
    {
      field: 'street2',
      headerName: 'Street 2',
      editable: false,
      hide: true,
      onCellDoubleClicked: this.confirmOpenEditOnDoubleClick.bind(this),
    },
    {
      field: 'city',
      headerName: 'City',
      editable: false,
      hide: true,
      onCellDoubleClicked: this.confirmOpenEditOnDoubleClick.bind(this),
    },
    {
      field: 'state',
      headerName: 'State/Province',
      editable: false,
      hide: true,
      onCellDoubleClicked: this.confirmOpenEditOnDoubleClick.bind(this),
    },
    {
      field: 'zip',
      headerName: 'Postal code',
      editable: false,
      hide: true,
      onCellDoubleClicked: this.confirmOpenEditOnDoubleClick.bind(this),
    },
    {
      field: 'country',
      headerName: 'Country',
      editable: false,
      hide: true,
      onCellDoubleClicked: this.confirmOpenEditOnDoubleClick.bind(this),
    },
    {
      field: 'notes',
      headerName: 'Notes',
      editable: true,
      hide: true,
      cellEditorParams: { textarea: true, rows: 5 },
    },
  ];

  public listId = input<string | null>(null);

  /** On a list's page: the name of the list when its members are chosen by hand, null for a smart list. */
  public staticListName = input<string | null>(null);
  public readonly listMembersChanged = output<void>();

  protected readonly listMembers = injectListMemberActions({
    object: 'people',
    grid: () => this.grid(),
    inline: this.inline,
    listId: this.listId,
    staticListName: this.staticListName,
    changed: () => this.listMembersChanged.emit(),
  });

  /** Grain total sentence for the header (spec §5): "{n} people total". */

  public ngOnInit() {
    // Mute every column except the bold "Name" door, so the door reads as the way in.
    for (const c of this.col) if (!c.doorColumn) c.cellClass = SECONDARY_CELL_CLASS;

    void this.initializeComponent();
  }

  /**
   * The four answers, spelled out, matching the households grid word for word.
   *
   * "Outside the map" and blank must stay different: the first means the address was tested against
   * every area and fell in none, the second that nothing has looked yet — no address, no
   * coordinates, or no match pass since the map was added.
   */
  /**
   * Head the three electoral columns in the campaign's own words, and drop the territory column for
   * an office that has no territory.
   *
   * Called before the grid is created, because the grid copies its column definitions once at init
   * and never re-reads them — and before the boundary-map read below, so a slow second request
   * cannot delay the words on screen.
   */
  private applyAreaLabels(): void {
    for (const c of this.col) {
      if (c.field === 'electoral_area') {
        // seatLabel() always resolves — "District" via the 'other' jurisdiction spec when the
        // campaign declares no jurisdiction.
        c.headerName = this.campaignCtx.seatLabel();
      }
      if (c.field === 'any_electoral_area') {
        c.headerName = `District`;
      }
      if (c.field === 'seat_status') {
        c.headerName = this.campaignCtx.seatTerritoryLabel();
      }
    }

    // An at-large office (a mayor, a governor) represents no area, so "in your seat" has no answer
    // for any person. Drop the column rather than offering an empty one in the column chooser.
    if (this.campaignCtx.activeSeatAreaNames().length === 0) {
      const at = this.col.findIndex((c) => c.field === 'seat_status');
      if (at >= 0) this.col.splice(at, 1);
    }
  }

  /**
   * Build one column per boundary map the workspace holds, each headed with that map's own name,
   * and decide which electoral columns the grid opens with.
   *
   * A household sits inside several boundaries at once. The "District" column is the default
   * answer: it lists every one of those areas in a single cell. A provincial campaign in Toronto
   * holds a riding map and a ward map, and each still gets a column of its own so a single level
   * can be sorted or filtered on its own — the same split the CSV export writes — but those
   * per-map columns all start hidden, because each only repeats part of what District already
   * shows. Any of them can be switched on from the column chooser.
   */
  private applyAreaColumns(areaColumns: readonly BoundaryAreaColumnType[]): void {
    const filterNote = areaFilterNote(this.auth.getUserSignal()()) ?? undefined;
    for (const c of this.col) {
      if (c.field && AREA_FIELDS.includes(c.field)) c.filterNote = filterNote;
    }

    // Nothing to fill the District column from until the workspace has a map, so it stays hidden.
    const anyCol = this.col.find((c) => c.field === 'any_electoral_area');
    if (anyCol) anyCol.hide = areaColumns.length === 0;

    // A workspace whose ONLY map is the campaign's own seat map: the seat column would repeat the
    // District column cell for cell, so it is removed rather than offered in the chooser as a
    // second identical column under a different word.
    if (areaColumns.length === 1 && areaColumns[0]?.is_seat_set) {
      const at = this.col.findIndex((c) => c.field === 'electoral_area');
      if (at >= 0) this.col.splice(at, 1);
    }

    // The campaign's own map is already the `electoral_area` column above, under the campaign's
    // word for it, so it does not get a second column here.
    const extras: ColDef[] = areaColumns
      .filter((column) => !column.is_seat_set)
      .map((column) => ({
        field: column.field,
        headerName: column.label,
        editable: false,
        hide: true,
        minWidth: 140,
        cellClass: SECONDARY_CELL_CLASS,
        filterNote,
      }));
    if (extras.length === 0) return;

    const anchor = this.col.findIndex((c) => c.field === 'any_electoral_area');
    this.col.splice(anchor < 0 ? this.col.length : anchor, 0, ...extras);
  }

  /** One column per custom field, at the end and hidden until somebody chooses it. */
  private applyCustomFields(fields: readonly CustomField[]): void {
    this.filterFields = withCustomFieldFilters(PEOPLE_FILTER_FIELDS, fields);
    this.col.push(
      ...fields.map((field): ColDef => ({
        field: customFieldKey(field.id),
        headerName: field.name,
        editable: false,
        hide: true,
        minWidth: 140,
        cellClass: SECONDARY_CELL_CLASS,
        valueFormatter: (params: CellParams) => customFieldDisplay(field, params.value, this.dates),
      })),
    );
  }

  private async initializeComponent(): Promise<void> {
    try {
      await this.campaignCtx.ensureLoaded();
    } catch (err) {
      // The heading still resolves without a loaded context, so a failed load costs a word rather
      // than the page. Matching the households grid, which does the same.
      console.error('Failed to load campaign context for person column headings', err);
    }
    this.applyAreaLabels();
    // Asked for now, so that the page waits for both answers and not for one after the other.
    const customFields = this.customFieldsSvc.load().catch((err: unknown) => {
      // As with the maps: a failed read costs these columns, not the grid.
      console.error('Failed to load the custom fields for the person columns', err);
      return [];
    });
    try {
      this.applyAreaColumns(await this.areaColumnsSvc.list(this.campaignCtx.activeCampaignId()));
    } catch (err) {
      // A failed read costs the per-map columns, not the grid: every fixed column is already built
      // and the rows still arrive with every field they always had.
      console.error('Failed to load boundary maps for person area columns', err);
    }
    this.applyCustomFields(await customFields);
    this.columnsReady.set(true);
    await Promise.all([this.loadTagOptions(), this.loadIssueOptions()]);
  }

  private async loadTagOptions() {
    try {
      this.tagOptionValues = await this.tagOptionsSvc.getTagNames('tag');
    } catch {
      this.tagOptionValues = [];
    }
  }

  private async loadIssueOptions() {
    try {
      this.issueOptionValues = await this.tagOptionsSvc.getTagNames('issue');
    } catch {
      this.issueOptionValues = [];
    }
  }

  protected confirmOpenEditOnDoubleClick(event: CellParams) {
    const householdId = event.data?.['household_id'];
    this.addressChangeModalId = typeof householdId === 'string' ? householdId : null;
    this.confirmAddressChange();
  }

  protected onAddressCellClicked(event: CellParams) {
    const householdId = event.data?.['household_id'];
    if (householdId) {
      void this.router.navigate(['households', householdId]);
    }
  }

  protected getTitle() {
    return 'People';
  }

  protected getDescription() {
    return 'Manage individual contact records, edit detail fields, track issues/tags, and configure household assignments.';
  }

  // The CSV import wizard (spec §17) replaced the old in-grid import modal —
  // one idiom for the job instead of two. See libs/uxcommon/csv-import for
  // the shared header-mapping heuristic this grid used to own inline.
  protected openImportDialog() {
    void this.router.navigate(['/imports/new'], { queryParams: { ...keepSetup(this.router), type: 'people' } });
  }

  protected routeToHouseholds() {
    this.confirmAddressEditDlg().close();

    if (this.addressChangeModalId !== null) {
      void this.router.navigate(['households', this.addressChangeModalId]);
    }
  }

  private confirmAddressChange(): void {
    this.confirmAddressEditDlg().show();
  }

  protected async confirmDelete(selectedRows?: GridRow[]): Promise<boolean | 'cancelled'> {
    const selected = selectedRows || this.grid()?.getSelectedRows() || [];
    if (!selected.length) {
      this.alertSvc.showError('No rows selected.');
      return 'cancelled';
    }

    const ids = selected.map((r) => String(r['id']));

    // Show standard delete confirmation
    const ok = await this.dialogs.confirm({
      title: deleteConfirmTitleFor(this.config.messages, selected.length),
      message: this.config.messages.deleteConfirmMessage,
      variant: this.config.messages.deleteConfirmVariant,
      icon: this.config.messages.deleteConfirmIcon,
      confirmText: this.config.messages.deleteConfirmText,
      cancelText: this.config.messages.deleteCancelText,
      allowBackdropClose: false,
    });
    if (!ok) return 'cancelled'; // The same people stay selected

    const end = this._loading.begin();
    try {
      // Call deleteMany without force, skipping global error toast
      await this.personsService.deleteMany(ids, undefined, true);
      this.alertSvc.showSuccess(deleteSuccessMessageFor(this.config.messages, ids.length));
    } catch (err) {
      // More than MAX_BULK_IDS people are deleted in several calls, so an earlier call may already
      // have deleted some. Say so: without it, "Cancel" below would read as "nobody was deleted".
      const deleted = deletedBeforeFailure(err);
      // Check if it's the captain error message
      const errMsg = getUserErrorMessage(err, this.config.messages.deleteFailed);
      if (errMsg.includes('team captains')) {
        // Ask the user if they want to proceed despite being a team captain
        const forceOk = await this.dialogs.confirm({
          title: 'Team captain warning',
          message: partialDeletePrefix(deleted, ids.length) + errMsg,
          variant: 'warning',
          confirmText: 'Yes, delete anyway',
          cancelText: 'Cancel',
        });
        if (forceOk) {
          try {
            await this.personsService.deleteMany(ids.slice(deleted), true, true);
            this.alertSvc.showSuccess(deleteSuccessMessageFor(this.config.messages, ids.length));
          } catch (forceErr) {
            const forceErrMsg = getUserErrorMessage(forceErr, 'We couldn’t delete the selected people. Try again.');
            this.alertSvc.showError(
              partialDeletePrefix(deleted + deletedBeforeFailure(forceErr), ids.length) + forceErrMsg,
            );
          }
        }
      } else {
        this.alertSvc.showError(partialDeletePrefix(deleted, ids.length) + errMsg);
      }
    } finally {
      end();
    }
    // The grid empties the selection and loads the rows again, also after a failure.
    return true;
  }
}

/** How many of the selected people were already deleted when a bulk delete failed. */
function deletedBeforeFailure(err: unknown): number {
  return err instanceof PartialBulkError ? err.completed : 0;
}

/** Opening sentence for a failure that came after some people were deleted; empty when none were. */
function partialDeletePrefix(deleted: number, selected: number): string {
  return deleted > 0 ? `${deleted} of the ${selected} selected people were already deleted. ` : '';
}
