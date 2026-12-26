import type { CellParams } from '../../../shared/components/datagrid/grid-defaults';
import type { GridRow } from '../../../shared/components/datagrid/types';
import { Component, ElementRef, OnInit, computed, inject, input, resource, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { FormField, form, required } from '@angular/forms/signals';
import { AddListType, UpdateListType } from '../../../../../../../libs/common/src';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { ListsRefreshService } from '@experiences/lists/services/lists-refresh.service';
import { buildDeleteConfirmMessage, deletionRefusal } from '@experiences/lists/services/list-consumers';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { Icon } from '@icons/icon';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { FormActions } from '@uxcommon/components/form-actions/form-actions';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DataGrid } from '@frontend/shared/components/datagrid/datagrid';
import { createLoadingGate } from '@uxcommon/loading-gate';

import type { ColumnDef as ColDef } from '@frontend/shared/components/datagrid/grid-defaults';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';

import { QueryBuilderComponent } from '@frontend/shared/components/query-builder/query-builder';
import {
  QueryBuilderNode,
  QueryBuilderGroupNode,
  cloneQueryBuilderNode,
  hasUnfinishedRule,
} from '../../../../../../../libs/common/src';
import { NUMERIC_RULE_FIELDS } from '@experiences/lists/services/list-rule-fields';
import { listRuleFields } from '@experiences/lists/services/list-rule-builder-fields';
import { smartListDraft } from '@experiences/lists/services/smart-list-from-filters';
import { CampaignContextService } from '@frontend/services/campaign-context.service';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { changedValues } from '../../../shared/changed-values';
import { Stepper } from '@uxcommon/components/stepper/stepper';

/** For the calls whose failure this page shows itself. */
const QUIET = { skipErrorHandler: true };

/** How long the rules must stay unchanged before the matching people are counted. */
const COUNT_TYPING_PAUSE_MS = 400;

const COUNT_FAILED = 'We couldn’t count the matches.';

/** What a list stores of its rules. Older lists keep them as a tag expression. */
interface ListDefinition {
  advancedFilterModel?: QueryBuilderGroupNode;
  filterModel?: { tags_expression?: QueryBuilderGroupNode };
}

@Component({
  selector: 'pc-household-filter-grid',
  imports: [DataGrid],
  template: `<pc-datagrid
    #grid
    [colDefs]="col"
    [disableDelete]="true"
    [disableExport]="true"
    [disableImport]="true"
    [disableRefresh]="true"
    [disableView]="disableView()"
    [limitToTags]="tags()"
    [allowFilter]="allowFilter()"
    [showToolbar]="showToolbar()"
    [enableSelection]="enableSelection()"
    [externalAdvancedFilterModel]="externalAdvancedFilterModel()"
    [ignoreGlobalSearch]="true"
  ></pc-datagrid>`,
  providers: [{ provide: AbstractAPIService, useExisting: HouseholdsService }],
})
export class HouseholdFilterGrid {
  private readonly grid = viewChild(DataGrid);

  protected col: ColDef[] = [
    {
      field: 'household',
      headerName: 'Address',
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
        const locationParts = [data['city'], data['state'], data['zip'], data['country']].filter(Boolean);
        if (streetParts.length) parts.push(streetParts.join(' ').trim());
        if (locationParts.length) parts.push(locationParts.join(', ').trim());
        return parts.join(', ').trim() || 'No household assigned';
      },
    },
    { field: 'persons_count', headerName: 'People' },
    { field: 'tags', headerName: 'Tags' },
  ];

  public allowFilter = input<boolean>(true);
  public showToolbar = input<boolean>(true);
  public enableSelection = input<boolean>(true);
  public disableView = input<boolean>(true);
  public externalAdvancedFilterModel = input<QueryBuilderGroupNode | null>(null);
  public readonly tags = input<string[]>([]);

  public getCountRowSelected() {
    return this.grid()?.getCountRowSelected() ?? 0;
  }
  public triggerFilterChanged() {
    this.grid()?.triggerFilterChanged();
  }
}

@Component({
  selector: 'pc-people-filter-grid',
  imports: [DataGrid],
  template: `<pc-datagrid
    #grid
    [colDefs]="col"
    [disableDelete]="true"
    [disableExport]="true"
    [disableImport]="true"
    [disableRefresh]="true"
    [disableView]="disableView()"
    [limitToTags]="tags()"
    [allowFilter]="allowFilter()"
    [showToolbar]="showToolbar()"
    [enableSelection]="enableSelection()"
    [externalAdvancedFilterModel]="externalAdvancedFilterModel()"
    [ignoreGlobalSearch]="true"
  ></pc-datagrid>`,
  providers: [{ provide: AbstractAPIService, useExisting: PersonsService }],
})
export class PeopleFilterGrid {
  private readonly grid = viewChild(DataGrid);

  protected col: ColDef[] = [
    { field: 'first_name', headerName: 'First name' },
    { field: 'last_name', headerName: 'Last name' },
    { field: 'email', headerName: 'Email' },
    { field: 'mobile', headerName: 'Mobile' },
    { field: 'tags', headerName: 'Tags' },
    {
      field: 'address',
      headerName: 'Address',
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
        const locationParts = [data['city'], data['state'], data['zip'], data['country']].filter(Boolean);
        if (streetParts.length) parts.push(streetParts.join(' ').trim());
        if (locationParts.length) parts.push(locationParts.join(', ').trim());
        return parts.join(', ').trim() || 'No household assigned';
      },
    },
  ];

  public allowFilter = input<boolean>(true);
  public showToolbar = input<boolean>(true);
  public enableSelection = input<boolean>(true);
  public disableView = input<boolean>(true);
  public externalAdvancedFilterModel = input<QueryBuilderGroupNode | null>(null);
  public readonly tags = input<string[]>([]);

  public getCountRowSelected() {
    return this.grid()?.getCountRowSelected() ?? 0;
  }
  public triggerFilterChanged() {
    this.grid()?.triggerFilterChanged();
  }
}

@Component({
  selector: 'pc-list-form',
  imports: [FormField, FormActions, PeopleFilterGrid, HouseholdFilterGrid, Icon, QueryBuilderComponent, Stepper],
  templateUrl: './list-form.html',
})
export class ListForm implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly alertSvc = inject(AlertService);
  private readonly householdsSvc = inject(HouseholdsService);
  private readonly listsSvc = inject(ListsService);
  private readonly personsSvc = inject(PersonsService);
  private readonly listsRefresh = inject(ListsRefreshService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly campaignCtx = inject(CampaignContextService);

  private _loading = createLoadingGate();
  private readonly householdGrid = viewChild(HouseholdFilterGrid);
  private readonly peopleGrid = viewChild(PeopleFilterGrid);

  protected readonly tagSvc = inject(TagsService);

  protected readonly id = signal<string | null>(null);
  protected readonly isNew = signal<boolean>(true);
  /** Whether the form holds the stored list. A new list has nothing to load. */
  protected readonly loadState = signal<'loading' | 'loaded' | 'error'>('loaded');

  /** Built-in list marker (§8) — set when editing one of the product-owned lists. */
  protected readonly systemKey = signal<string | null>(null);
  protected readonly isSystem = computed<boolean>(() => this.systemKey() != null);

  /** Disables Save immediately on click — the loading gate stays false for its first
   *  300ms by design, which would leave a double-click window. */
  protected readonly saving = signal(false);

  protected readonly payload = signal({
    name: '',
    description: '',
    object: 'people' as 'people' | 'households',
    is_dynamic: false,
  });

  protected readonly form = form(this.payload, (p) => {
    required(p.name);
  });

  protected readonly nameMissing = computed(() => this.form.name().invalid() && this.form.name().touched());

  /** The rules that the last successful save of a new list sent. */
  private readonly savedRules = signal<QueryBuilderGroupNode | null>(null);

  /** The rules live outside the form. Only a new list saves them; a stored list keeps its own. */
  private readonly unsavedRules = computed<readonly string[]>(() => {
    const rules = this.rulesRoot();
    return this.isNew() && this.hasAnyRule(rules) && rules !== this.savedRules() ? ['rules'] : [];
  });

  /** Narrates "Unsaved changes · N fields" and powers canDeactivate below. */
  protected readonly unsavedChanges = injectUnsavedChanges(this.form, this.payload, this.unsavedRules);

  protected readonly listType = computed<'people' | 'households'>(() => this.payload().object);

  /**
   * The active campaign's own word for the seat it contests (Ward, Riding, Congressional district).
   * Never empty: before the context loads, and for a campaign that declares no jurisdiction,
   * `CampaignContextService.seatLabel()` resolves through the 'other' spec and says "District".
   */
  protected readonly seatLabel = computed<string>(() => this.campaignCtx.seatLabel());

  /**
   * Why the rule builder offers two electoral fields rather than one. Shown as a sentence under the
   * builder, because the picker is a bare list of labels and a person choosing between them has no
   * other way to learn that one is exact and the other spans every map.
   */
  protected readonly electoralFieldNote = computed<string>(() => {
    const seat = this.seatLabel();
    return (
      `A household sits inside several boundaries at once, so electoral geography is two fields. ` +
      `"${seat}" is the household's area on this campaign's own map, one value per household, so it ` +
      `compares exactly. "Any electoral boundary" searches every map this workspace holds at every ` +
      `level, joined into one line, so use "contains" to reach everyone in a precinct or a district ` +
      `that is not this campaign's own map.`
    );
  });

  /** What the negative operators do with records that have no value. Shown under the builder. */
  protected readonly noValueNote = computed<string>(() => {
    const noun = this.listType();
    return (
      `“Is set, but not” and “is set, without” leave out ${noun} with no value. On tags and issues, “has one …” ` +
      `matches ${noun} with at least one other tag or issue, even if they also have the one you name. ` +
      `To include ${noun} with no value, use OR with an “is empty” or “is not set” rule.`
    );
  });

  protected readonly isDynamic = computed<boolean>(() => this.payload().is_dynamic);

  /**
   * Also drops the rules the new type has no field for. The server ignores a rule on a field it does
   * not know, so a kept "First name" rule would make a household list hold every household.
   */
  protected setObject(object: 'people' | 'households'): void {
    if (object === this.listType()) return;
    this.payload.update((p) => ({ ...p, object }));

    const fields = new Set(this.listFields().map((field) => field.name));
    let removed = 0;
    const keepKnown = (group: QueryBuilderGroupNode): QueryBuilderGroupNode => ({
      ...group,
      rules: group.rules.flatMap((node): QueryBuilderNode[] => {
        if (node.kind === 'group') {
          const kept = keepKnown(node);
          return kept.rules.length ? [kept] : [];
        }
        if (fields.has(node.field)) return [node];
        removed += 1;
        return [];
      }),
    });
    const rules = keepKnown(this.rulesRoot());
    if (removed === 0) return;
    this.rulesRoot.set(rules);
    this.alertSvc.showInfo(
      removed === 1
        ? `Removed 1 rule because it does not apply to ${object}.`
        : `Removed ${removed} rules because they do not apply to ${object}.`,
    );
  }

  protected setDynamic(is_dynamic: boolean): void {
    this.payload.update((p) => ({ ...p, is_dynamic }));
  }

  public ngOnInit(): void {
    void this.loadOnInit();
  }

  private async loadOnInit(): Promise<void> {
    const mode = this.route.snapshot.data['mode'] as 'new' | 'edit' | undefined;
    const id = mode === 'edit' ? this.route.snapshot.paramMap.get('id') : null;
    // Set before anything is read, so the address of a stored list never shows the form of a new one.
    this.isNew.set(mode !== 'edit');
    this.id.set(id);
    // The edit form has no rule picker, so it does not wait for the campaigns.
    if (id) return this.loadList();
    this.startFromFilters();
    // The electoral rule field of a new list is labelled with the campaign's own word. A failure costs
    // that word only, and the app-wide message reports it.
    try {
      await this.campaignCtx.ensureLoaded();
    } catch (err) {
      console.error('Failed to load the campaigns for the rule labels', err);
    }
  }

  /** "Save as smart list" on People or Households passes the filters on as rules, so only a name is left. */
  private startFromFilters(): void {
    const draft = smartListDraft(window.history.state);
    if (!draft) return;
    this.payload.update((p) => ({ ...p, object: draft.object, is_dynamic: true }));
    this.rulesRoot.set(draft.rules);
    this.step.set(3);
  }

  /** The name and description of the stored list as loaded or last saved. A save sends the differences. */
  private stored: UpdateListType | null = null;

  private values(): UpdateListType {
    const { name, description } = this.payload();
    return { name, description: description || null };
  }

  protected async loadList() {
    const id = this.id();
    if (!id) return;
    this.loadState.set('loading');
    const end = this._loading.begin();
    try {
      const list = await this.listsSvc.getById(id, QUIET);
      if (list) {
        this.systemKey.set(list.system_key ?? null);
        this.payload.set({
          name: list.name ?? '',
          description: list.description ?? '',
          object: list.object === 'households' ? 'households' : 'people',
          is_dynamic: list.is_dynamic === true,
        });
        this.stored = this.values();

        const definition = list.definition as ListDefinition | null;
        if (definition) {
          if (definition.advancedFilterModel) {
            this.rulesRoot.set(definition.advancedFilterModel);
          } else if (definition.filterModel?.tags_expression) {
            this.rulesRoot.set(definition.filterModel.tags_expression);
          }
        }
      }
      this.loadState.set(list ? 'loaded' : 'error');
    } catch (err) {
      this.loadState.set('error');
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t load this list. Refresh the page to try again.'));
    } finally {
      end();
    }
  }

  protected readonly countRowSelected = computed(() => {
    const type = this.listType();
    if (type === 'people') {
      return this.peopleGrid()?.getCountRowSelected() ?? 0;
    } else {
      return this.householdGrid()?.getCountRowSelected() ?? 0;
    }
  });

  protected readonly btnLabel = computed(() => {
    const isDynamic = this.isDynamic();
    const count = this.countRowSelected();
    return !isDynamic && count > 0 ? `SAVE (${count} selected)` : 'SAVE';
  });

  /** "1,284 people" / "1 household" — noun agrees with count and object (§8). */
  protected readonly matchNoun = computed<string>(() => {
    const n = this.matchCount() ?? 0;
    const people = n === 1 ? 'person' : 'people';
    const households = n === 1 ? 'household' : 'households';
    return this.listType() === 'people' ? people : households;
  });

  private formatCount(value: number): string {
    return new Intl.NumberFormat().format(value);
  }

  /** Live preview headline — the count does its math in public (§8). */
  protected readonly matchSentence = computed<string>(() => {
    if (this.rulesError()) return 'Complete all rules to see who matches.';
    if (this.counting()) return 'Counting matches…';
    if (this.countFailed()) return `${COUNT_FAILED} You can still create the list.`;
    const n = this.matchCount();
    if (n == null) return '';
    return `Matches ${this.formatCount(n)} ${this.matchNoun()} right now`;
  });

  /** Verbatim §8 mode note beneath the live count — differs by list type. */
  protected readonly modeNote = computed<string>(() =>
    this.isDynamic()
      ? 'this count keeps changing on its own; the rules re-run automatically as records change.'
      : "the rules run once when you create the list. Today's matches are saved as fixed members. New matching people are NOT added later.",
  );

  /** Verbatim §8 create-button label — carries the scale it will act on, once that is known. */
  protected readonly createLabel = computed<string>(() => {
    const count = this.matchCount();
    if (count == null) return this.isDynamic() ? 'Create smart list' : 'Create static list';
    const n = this.formatCount(count);
    return this.isDynamic() ? `Create smart list (${n} now)` : `Create static list (snapshot ${n})`;
  });

  protected readonly rulesRoot = signal<QueryBuilderGroupNode>({
    kind: 'group',
    id: 'root',
    conjunction: 'AND',
    rules: [],
  });

  protected readonly listFields = computed(() => listRuleFields(this.listType(), this.seatLabel()));

  protected externalRowFilter = (row: GridRow) => {
    const tags: string[] = Array.isArray(row['tags']) ? row['tags'].filter(Boolean) : [];
    return this.evalGroupWithRow(this.rulesRoot(), new Set(tags), row);
  };
  protected isLoading = this._loading.visible;

  protected readonly rulesError = computed<string | null>(() =>
    hasUnfinishedRule({ advancedFilterModel: this.rulesRoot() })
      ? 'Complete all rules (enter a search term or value)'
      : null,
  );

  protected readonly matchCountResource = resource({
    params: () => ({
      rules: this.rulesRoot(),
      object: this.listType(),
      hasRules: this.hasAnyRule(this.rulesRoot()),
      hasError: !!this.rulesError(),
    }),
    loader: async ({ params, abortSignal }) => {
      // Each count reads the whole people table. The rules change on every keystroke, so wait for a
      // pause in typing; a newer change aborts this run before it asks the server.
      await new Promise((resolve) => setTimeout(resolve, COUNT_TYPING_PAUSE_MS));
      if (abortSignal.aborted) return 0;
      if (params.hasError) {
        return 0;
      }

      const svc = params.object === 'people' ? this.personsSvc : this.householdsSvc;
      if (!params.hasRules) return await svc.count();
      const res = (await svc.getAll({
        advancedFilterModel: params.rules,
        limit: 1,
      })) as { count: number };
      return res?.count ?? 0;
    },
  });

  /** Null while it is not known: before the first count, with an unfinished rule, or after a failure. */
  protected readonly matchCount = computed<number | null>(() => {
    // hasValue(): reading the value of a failed request throws, and that stops the page from being drawn.
    if (this.rulesError() || !this.matchCountResource.hasValue()) return null;
    return this.matchCountResource.value();
  });

  private readonly countFailed = computed(() => this.matchCountResource.status() === 'error');

  /** What the rule builder shows in place of the count. */
  protected readonly countProblem = computed<string | null>(
    () => this.rulesError() ?? (this.countFailed() ? COUNT_FAILED : null),
  );

  protected readonly counting = this.matchCountResource.isLoading;

  // Wizard state
  protected step = signal<1 | 2 | 3 | 4>(1);

  protected back() {
    const s = this.step();
    if (s > 1) this.goto((s - 1) as unknown as 1 | 2 | 3 | 4);
  }

  protected readonly wizardSteps = [
    { id: '1', label: 'Type' },
    { id: '2', label: 'Mode' },
    { id: '3', label: 'Filters' },
    { id: '4', label: 'Preview' },
  ];

  protected openStep(id: string): void {
    const target = ([1, 2, 3, 4] as const).find((step) => String(step) === id);
    if (target) this.goto(target);
  }

  protected goto(step: 1 | 2 | 3 | 4) {
    this.step.set(step);
    if (this.countFailed()) this.matchCountResource.reload();
  }

  protected next() {
    const s = this.step();
    if (s < 4) this.goto((s + 1) as unknown as 1 | 2 | 3 | 4);
  }

  protected onRulesChanged() {
    this.rulesRoot.update((g) => cloneQueryBuilderNode(g) as QueryBuilderGroupNode);
    this.peopleGrid()?.triggerFilterChanged();
    this.householdGrid()?.triggerFilterChanged();
  }

  /**
   * @param done supplied by the leave guard; when present the method reports back instead of
   * navigating, because the router is already mid-navigation.
   * @returns whether the write landed.
   */
  protected async save(done: (() => void) | Event, stayPut = false): Promise<boolean> {
    let doneFn: () => void = () => {
      /* no-op default */
    };
    if (done instanceof Event) {
      done.preventDefault();
    } else if (typeof done === 'function') {
      doneFn = done;
    }

    // Without the stored values every field would be sent, and an empty form would erase the record.
    if (this.loadState() !== 'loaded') {
      this.alertSvc.showError('This list has not loaded, so nothing was saved. Reload the page and try again.');
      return false;
    }

    this.form().markAsTouched();
    if (this.form().invalid()) {
      // The name box is on the last step, and the leave guard can save from any step.
      if (this.isNew()) this.goto(4);
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }
    if (this.saving()) return false;

    const rules = this.rulesRoot();
    const rulesError = this.isNew() ? this.rulesError() : null;
    if (rulesError) {
      this.alertSvc.showError(rulesError);
      this.goto(3);
      return false;
    }

    const formValue = this.payload();
    const values = this.values();
    const listId = this.id();
    if (!this.isNew() && !listId) return false;
    const changes = changedValues(this.stored, values);
    if (!this.isNew() && Object.keys(changes).length === 0) {
      // Nothing to store: Save only closes the page.
      this.form().reset();
      doneFn();
      if (!stayPut) await this.router.navigate(['/lists', listId ?? '']);
      return true;
    }

    this.saving.set(true);
    const end = this._loading.begin();
    let savePromise;

    if (this.isNew()) {
      const payload: AddListType = {
        name: formValue.name,
        description: formValue.description || null,
        object: formValue.object,
        is_dynamic: formValue.is_dynamic,
      };

      // The rules and nothing else. The preview grid also has the text of the top search box, a sort
      // and column filters; saved with the list, they would limit its members without showing it.
      // A static list sends no member ids: the backend saves everyone the rules match.
      payload.definition = { filterModel: { tags_expression: rules }, advancedFilterModel: rules };
      savePromise = this.listsSvc.add(payload);
    } else {
      savePromise = this.listsSvc.update(listId ?? '', changes, QUIET);
    }

    try {
      await savePromise;
      // Nothing is unsaved any more: without this the leave guard asks about the name just saved.
      this.form().reset();
      this.stored = values;
      this.savedRules.set(rules);
      this.alertSvc.showSuccess(this.isNew() ? 'List added' : 'List updated');
      this.listsRefresh.trigger();
      doneFn();
      // The leave guard's save must not navigate — the router is already doing that.
      if (!stayPut) {
        await this.router.navigate(this.isNew() ? ['/lists'] : ['/lists', listId ?? '']);
      }
      return true;
    } catch (err) {
      this.alertSvc.showError(
        getUserErrorMessage(
          err,
          this.isNew() ? 'We couldn’t add the list. Try again.' : 'We couldn’t update the list. Try again.',
        ),
      );
      return false;
    } finally {
      end();
      this.saving.set(false);
    }
  }

  /** Asks before a changed name, a changed description or the rules of a new list are lost. */
  public canDeactivate(): Promise<boolean> {
    return this.unsavedChanges.confirmDiscardIfDirty(this.payload().name || 'this list', () =>
      this.save(() => undefined, true),
    );
  }

  protected async deleteList() {
    const id = this.id();
    if (this.isNew() || !id || this.isSystem()) return;
    let consumers: unknown = null;
    try {
      consumers = await this.listsSvc.getConsumers(id);
    } catch {
      // Fall back to the generic body if consumers can't be loaded.
    }
    const refusal = deletionRefusal(consumers);
    if (refusal !== null) {
      this.alertSvc.showError(refusal);
      return;
    }
    const listName = this.payload().name;
    const confirmed = await this.dialogs.confirm({
      title: 'Delete list',
      message: buildDeleteConfirmMessage(listName, consumers),
      variant: 'danger',
      confirmText: 'Delete list',
      // Safe action styled primary (§8): "Keep list" is the reassuring default.
      cancelText: 'Keep list',
    });
    if (!confirmed) return;

    const end = this._loading.begin();
    try {
      await this.listsSvc.delete(id);
      this.listsRefresh.trigger();
      this.form().reset(); // there is nothing left to save, so leaving must not ask
      this.alertSvc.showSuccess('List deleted');
      await this.router.navigate(['/lists']);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t delete the list. Try again.'));
    } finally {
      end();
    }
  }

  private evalGroupWithRow(group: QueryBuilderGroupNode, tagSet: Set<string>, row: GridRow): boolean {
    const results = group.rules.map((it) =>
      this.isRule(it)
        ? this.evalRule(it, tagSet, row)
        : this.evalGroupWithRow(it as QueryBuilderGroupNode, tagSet, row),
    );
    if (group.conjunction === 'AND') return results.every(Boolean);
    return results.some(Boolean);
  }

  private evalRule(rule: { field: string; op: string; value?: unknown }, tagSet: Set<string>, row: GridRow): boolean {
    const field = rule.field;
    const op = rule.op;
    const val = rule.value;

    if (field === 'tag' || field === 'tags' || field === 'issues') {
      if (!val) return false;
      const has = tagSet.has(String(val));
      return op === 'eq' || op === 'equals' || op === 'contains' ? has : !has;
    }

    // The activity-history fields compare as numbers, mirroring the server's numeric branch in
    // buildRuleExpression. NULL = never happened, which only the is set / is not set operators
    // match.
    if ((NUMERIC_RULE_FIELDS as readonly string[]).includes(field)) {
      const raw = row?.[field];
      const rowNum = raw == null || raw === '' ? null : Number(raw);
      const hasValue = rowNum != null && !Number.isNaN(rowNum);
      if (op === 'empty' || op === 'isEmpty') return !hasValue;
      if (op === 'notempty' || op === 'isNotEmpty') return hasValue;
      const cmp = Number(String(val ?? '').trim());
      if (!hasValue || !Number.isFinite(cmp)) return false;
      switch (op) {
        case 'gt':
          return rowNum > cmp;
        case 'gte':
          return rowNum >= cmp;
        case 'lt':
          return rowNum < cmp;
        case 'lte':
          return rowNum <= cmp;
        case 'equals':
        case 'eq':
          return rowNum === cmp;
        case 'notEquals':
        case 'neq':
          return rowNum !== cmp;
        default:
          return true;
      }
    }

    // For other fields, retrieve the row value
    const rowVal = String(row?.[field] ?? '')
      .trim()
      .toLowerCase();
    const searchVal = String(val ?? '')
      .trim()
      .toLowerCase();

    const isEmpty = rowVal.length === 0;

    switch (op) {
      case 'empty':
      case 'isEmpty':
        return isEmpty;
      case 'notempty':
      case 'isNotEmpty':
        return !isEmpty;
      case 'equals':
      case 'eq':
        return rowVal === searchVal;
      case 'notEquals':
      case 'neq':
        return rowVal !== searchVal;
      case 'contains':
        return rowVal.includes(searchVal);
      case 'notContains':
        return !rowVal.includes(searchVal);
      case 'startsWith':
        return rowVal.startsWith(searchVal);
      case 'endsWith':
        return rowVal.endsWith(searchVal);
      default:
        return true;
    }
  }

  private isRule(item: QueryBuilderNode): item is {
    kind: 'rule';
    id: string;
    field: string;
    op: string;
    value?: unknown;
  } {
    return item.kind === 'rule';
  }

  private hasAnyRule(group: QueryBuilderGroupNode): boolean {
    const stack: QueryBuilderNode[] = [...group.rules];
    while (stack.length) {
      const item = stack.pop();
      if (!item) break;
      if (item.kind === 'rule') return true;
      if (item.kind === 'group') stack.push(...item.rules);
    }
    return false;
  }
}
