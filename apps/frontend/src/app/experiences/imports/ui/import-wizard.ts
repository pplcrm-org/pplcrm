import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import {
  CompaniesImportMappingObj,
  HouseholdsImportMappingObj,
  MAX_IMPORT_FILE_BYTES,
  MAX_PAGE_SIZE,
  PLANS_BY_KEY,
  PersonsImportMappingObj,
  TasksImportMappingObj,
  decodeCsvBytes,
  emailSchema,
  contactLimitFor,
  importRowLimitFor,
  planDisplayName,
  withoutByteOrderMark,
  withoutFormulaGuard,
} from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { DetailHeader } from '@uxcommon/components/detail-header/detail-header';
import { FilePicker } from '@uxcommon/components/file-picker/file-picker';
import { Notice } from '@uxcommon/components/notice/notice';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { createRequestGuard } from '@uxcommon/request-guard';

import { keepSetup } from '../../../layout/setup-return-bar';
import { AuthService } from '../../../auth/auth-service';
import { isServerUnreachable, getUserErrorMessage } from '../../../services/api/user-message';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { confirmDiscard, warnBeforeTabCloses } from '../../../services/unsaved-changes-guard';
import { CompaniesService } from '../../companies/services/companies-service';
import { HouseholdsService } from '../../households/services/households-service';
import { ListsService } from '../../lists/services/lists-service';
import { PersonsService } from '../../persons/services/persons-service';
import { TasksService } from '../../tasks/services/tasks-service';
import {
  IMPORT_ENTITY_CONFIGS,
  IMPORT_ENTITY_TYPES,
  autoMapHeaders,
  isImportEntityType,
  type ImportEntityType,
  withCustomFieldColumns,
} from '../import-entity-config';
import { CustomFieldsService } from '../../../services/custom-fields.service';
import { ImportWatchService } from '../services/import-watch.service';
import { ImportsService } from '../services/imports-service';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { ProgressBar } from '@uxcommon/components/progress-bar/progress-bar';
import { Stepper } from '@uxcommon/components/stepper/stepper';
import { subscriberPriceNote, type SubscriberPriceNote } from './subscriber-price-note';
import { addressLookupTiming } from '../../../auth/workspace-access';

/** The four steps of the CSV import wizard (spec §17), in order. */
type WizardStep = 'upload' | 'map' | 'review' | 'confirm';

/** What the import would do to the subscriber count and the price, once everyone in the file is subscribed. */
type SubscriberCheck =
  | { status: 'not_run' }
  | { status: 'running' }
  | { status: 'failed' }
  | { status: 'complete'; note: SubscriberPriceNote };

type DuplicateDecision = 'merge' | 'skip' | 'import_new';

interface DuplicateMatch {
  email: string;
  person_id: string;
  name: string;
  slug: string | null;
}

/** Confirm & run step state, modeled as a discriminated union (never a bag of optionals). */
type RunState =
  | { status: 'idle' }
  | { status: 'running' }
  /** Started, and without a result after POLL_TIMEOUT_MS. Not a failure: the server is still working on it. */
  | { status: 'still_running' }
  /** The server was asked to start it, and no answer came back. Nobody here knows whether it runs. */
  | { status: 'no_answer' }
  | {
      status: 'done';
      inserted: number;
      merged: number;
      skipped: number;
      errors: number;
      tag: string | null;
      importId: string | null;
    }
  | { status: 'error'; message: string };

/** What is known about duplicates in the file: nothing before the check has answered. */
type DuplicateCheck = 'not_run' | 'running' | 'complete' | 'failed';

/** How long to wait between status polls once an import has been queued. */
const POLL_INTERVAL_MS = 1500;
/** After this long the page says that the import takes long. The import itself keeps running server-side. */
const POLL_TIMEOUT_MS = 120_000;
/** From then on the page asks less often, until the import ends or the page is left. */
const SLOW_POLL_INTERVAL_MS = 5000;
/** The backend's `checkDuplicateEmails` input cap (persons/trpc.router.ts) — chunk requests to stay under it. */
const DUPLICATE_CHECK_BATCH_SIZE = 2000;
/** The same for `countNewSubscribers`. */
const SUBSCRIBER_CHECK_BATCH_SIZE = 5000;
/**
 * Files at or under this size are parsed in full in the browser, exactly as before the upload
 * transport: full row counts, the duplicate pre-check, and per-row email review all still run.
 * Bigger files switch to preview mode (head-only parse, server-side checks).
 */
const FULL_PARSE_MAX_BYTES = 2 * 1024 * 1024;
/** Preview mode reads only this much of the file's head for headers + mapping samples. */
const PREVIEW_HEAD_BYTES = 512 * 1024;
/** Preview mode keeps at most this many parsed rows — plenty for mapping samples. */
const PREVIEW_ROW_LIMIT = 1000;
/** What a text decoder writes for a byte that it cannot read. */
const UNREADABLE_CHARACTER = '\uFFFD';
const UNREADABLE_FILE = 'We couldn’t read that file. Check that it is a CSV file, then try again.';
/** The file-size cap in the unit the error message quotes. */
const MAX_IMPORT_FILE_MB = MAX_IMPORT_FILE_BYTES / (1024 * 1024);

const startingLower = (label: string): string => label.charAt(0).toLowerCase() + label.slice(1);

@Component({
  selector: 'pc-import-wizard',
  imports: [
    DetailHeader,
    FilePicker,
    Icon,
    LoadingBlock,
    NgTemplateOutlet,
    Notice,
    PcNumberPipe,
    ProgressBar,
    RouterLink,
    StatusBadge,
    Stepper,
  ],
  templateUrl: './import-wizard.html',
})
export class ImportWizard {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly alerts = inject(AlertService);

  protected readonly crumbs = signal<PcBreadcrumb[]>([
    { label: 'Imports', route: '/imports' },
    { label: 'New import' },
  ]);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly personsService = inject(PersonsService);
  private readonly companiesService = inject(CompaniesService);
  private readonly householdsService = inject(HouseholdsService);
  private readonly tasksService = inject(TasksService);
  private readonly importsService = inject(ImportsService);
  private readonly importWatch = inject(ImportWatchService);
  private readonly listsService = inject(ListsService);
  private readonly auth = inject(AuthService);

  /**
   * The signed-in user carries `tenant_plan` (set server-side in sanitizeUser) — the same
   * plan-mirror idiom the sidebar and settings page use. The row limit itself is computed by
   * the shared `importRowLimitFor` from plans.ts, so the browser holds no plan-resolution
   * logic of its own; the import job re-enforces the limit authoritatively server-side.
   */
  private readonly user = this.auth.getUserSignal();

  private readonly _duplicateCheck = createLoadingGate();
  protected readonly checkingDuplicates = this._duplicateCheck.visible;

  // --- What are you importing? ---
  protected readonly entityTypes = IMPORT_ENTITY_TYPES;
  protected readonly configs = IMPORT_ENTITY_CONFIGS;
  private readonly requestedType = this.route.snapshot.queryParamMap.get('type');
  protected readonly entity = signal<ImportEntityType>(
    isImportEntityType(this.requestedType) ? this.requestedType : 'people',
  );
  private readonly customFields = inject(CustomFieldsService);
  protected readonly config = computed(() =>
    withCustomFieldColumns(IMPORT_ENTITY_CONFIGS[this.entity()], this.customFields.fields()),
  );

  protected readonly step = signal<WizardStep>('upload');
  protected readonly stepOrder: WizardStep[] = ['upload', 'map', 'review', 'confirm'];
  protected readonly stepLabels: Record<WizardStep, string> = {
    upload: 'Upload',
    map: 'Map columns',
    review: 'Review',
    confirm: 'Import',
  };
  protected readonly currentStepIndex = computed(() => this.stepOrder.indexOf(this.step()));

  /** The limits the upload step states up front, so nobody maps columns for a file we then refuse. */
  protected readonly maxFileMb = MAX_IMPORT_FILE_MB;
  /** THIS workspace's per-file row limit — per plan (5,000 Free / 100,000 paid), never a hardcoded number. */
  protected readonly maxRows = computed(() => importRowLimitFor(this.user()?.tenant_plan));

  /**
   * A step is reachable once its prerequisite data exists — never skip ahead of validation. While an
   * import runs no other step is, because the earlier ones lead to importing the same file again.
   */
  protected canReachStep(target: WizardStep): boolean {
    if (this.importActive()) return target === this.step();
    const targetIdx = this.stepOrder.indexOf(target);
    if (targetIdx <= this.currentStepIndex()) return true;
    if (target === 'map') return this.rowCount() > 0;
    if (target === 'review') return this.canContinueToReview();
    return false;
  }

  protected readonly wizardSteps = computed(() =>
    this.stepOrder.map((id) => ({
      id,
      label: this.stepLabels[id],
      locked: !this.canReachStep(id),
      lockedReason: this.importActive() ? 'The import is running' : 'Complete the current step first',
    })),
  );

  protected goToStepId(id: string): void {
    const target = this.stepOrder.find((step) => step === id);
    if (target) this.goToStep(target);
  }

  // --- Upload ---
  protected readonly parsing = signal(false);
  protected readonly fileName = signal<string | null>(null);
  /**
   * The picked file, exactly as picked. On Confirm it is PUT to blob storage whole and the server
   * parses it — the mutation payload is never built from the parsed rows, in either parse mode.
   */
  private sourceFile: File | null = null;
  /**
   * True when the file was too big to parse fully in the browser: only its head was parsed, for
   * headers and mapping samples. Row totals, skips and duplicate handling then happen server-side
   * during the import, and the Review step says so instead of quoting preview-only numbers.
   */
  protected readonly previewMode = signal(false);
  protected readonly headers = signal<string[]>([]);
  /** The cells of each parsed row in file order, because two columns can have the same heading. */
  protected readonly rawRows = signal<string[][]>([]);

  protected readonly rowCount = computed(() => this.rawRows().length);
  protected readonly columnCount = computed(() => this.headers().length);

  // --- Map columns ---
  protected readonly mapping = signal<string[]>([]); // index-aligned with headers()

  protected readonly mappedColumnCount = computed(() => this.mapping().filter((m) => !!m).length);
  protected readonly skippedColumnCount = computed(() => this.columnCount() - this.mappedColumnCount());

  /** Required fields (e.g. a company/task name) that no column is mapped to yet. */
  protected readonly missingRequiredFields = computed(() => {
    const mapped = new Set(this.mapping().filter((m) => !!m));
    return this.config().requiredFields.filter((field) => !mapped.has(field));
  });
  protected readonly missingRequiredFieldLabels = computed(() =>
    this.missingRequiredFields()
      .map((field) => this.config().fieldLabels[field] ?? field)
      .join(', '),
  );
  protected readonly canContinueToReview = computed(
    () => this.mappedColumnCount() > 0 && this.missingRequiredFields().length === 0,
  );

  /** Every parsed row, with only its mapped, non-blank fields — drives the Review step's numbers. */
  protected readonly mappedRows = computed(() => {
    const mapping = this.mapping();
    return this.rawRows().map((row) => {
      const out: Record<string, string> = {};
      mapping.forEach((field, idx) => {
        if (!field) return;
        const value = withoutFormulaGuard((row[idx] ?? '').trim()).trim();
        if (value && !(field in out)) out[field] = value;
      });
      return out;
    });
  });

  protected readonly importableRowCount = computed(
    () => this.mappedRows().filter((row) => Object.keys(row).length > 0).length,
  );

  /** Rows that have data but are missing a required field — the backend would skip them anyway. */
  protected readonly missingRequiredRowCount = computed(() => {
    const required = this.config().requiredFields;
    if (required.length === 0) return 0;
    return this.mappedRows().filter((row) => Object.keys(row).length > 0 && required.some((field) => !row[field]))
      .length;
  });

  /** "12 rows have no company name and will be skipped". */
  protected readonly skippedRowsText = computed(() => {
    const { requiredFields, fieldLabels } = this.config();
    const missing = requiredFields.map((field) => startingLower(fieldLabels[field] ?? field)).join(' or ');
    const count = this.missingRequiredRowCount();
    return `${this.counted(count, 'row')} ${count === 1 ? 'has' : 'have'} no ${missing} and will be skipped`;
  });

  // --- Review ---
  protected readonly duplicateDecision = signal<DuplicateDecision>('merge');
  /** Whether the user said that everyone in the file agreed to get email. */
  protected readonly emailConsent = signal(false);
  /** The tick under that answer: the statement that is recorded with their name. */
  protected readonly emailConsentConfirmed = signal(false);
  private readonly subscriberCheck = signal<SubscriberCheck>({ status: 'not_run' });
  private readonly subscriberCheckGuard = createRequestGuard(this.destroyRef);
  protected readonly checkingSubscribers = computed(() => this.subscriberCheck().status === 'running');
  protected readonly subscriberCheckFailed = computed(() => this.subscriberCheck().status === 'failed');
  protected readonly subscriberNote = computed(() => {
    const check = this.subscriberCheck();
    return check.status === 'complete' ? check.note : null;
  });
  /** Only a file with email addresses can subscribe anyone. */
  protected readonly asksForConsent = computed(
    () => this.config().supportsEmailReview && this.mapping().includes('email'),
  );
  /** The import subscribes people. */
  protected readonly subscribes = computed(() => this.asksForConsent() && this.emailConsent());
  /** Nobody is subscribed before the user confirmed it and saw what it costs. */
  protected readonly consentIncomplete = computed(() => {
    if (!this.subscribes()) return false;
    const note = this.subscriberNote();
    return !this.emailConsentConfirmed() || note === null || note.kind === 'refused';
  });
  protected readonly tagsText = signal('');
  protected readonly listName = signal('');
  protected readonly existingListNames = signal<string[]>([]);
  protected readonly duplicateMatches = signal<DuplicateMatch[]>([]);
  protected readonly duplicateCheck = signal<DuplicateCheck>('not_run');
  private readonly duplicateCheckGuard = createRequestGuard(this.destroyRef);
  /** A batch of the duplicate check failed — distinct from a genuine "no duplicates" result. */
  protected readonly duplicateCheckFailed = computed(() => this.duplicateCheck() === 'failed');

  protected readonly emailRows = computed(() =>
    this.mappedRows()
      .map((row, idx) => ({ idx: idx + 1, email: row['email'] ?? '' }))
      .filter((r) => !!r.email),
  );
  protected readonly validEmailRows = computed(() =>
    this.emailRows().filter((r) => emailSchema.safeParse(r.email).success),
  );
  protected readonly badEmailRows = computed(() => {
    if (!this.config().supportsEmailReview) return [];
    return this.emailRows().filter((r) => !emailSchema.safeParse(r.email).success);
  });
  protected readonly duplicateRowCount = computed(() => {
    const matched = new Set(this.duplicateMatches().map((m) => m.email.toLowerCase()));
    return this.validEmailRows().filter((r) => matched.has(r.email.toLowerCase())).length;
  });
  /** Rows whose email address an earlier row of this file already has. */
  private readonly repeatedEmailRows = computed(() => {
    const seen = new Set<string>();
    return this.validEmailRows().filter((r) => {
      const email = r.email.toLowerCase();
      if (seen.has(email)) return true;
      seen.add(email);
      return false;
    });
  });
  protected readonly repeatedEmailRowCount = computed(() => this.repeatedEmailRows().length);
  /** How many rows the choice about duplicates is applied to, or null while that is not known. */
  protected readonly duplicateChoiceRowCount = computed(() => {
    if (this.duplicateCheck() !== 'complete') return null;
    const matched = new Set(this.duplicateMatches().map((m) => m.email.toLowerCase()));
    const repeated = new Set(this.repeatedEmailRows().map((r) => r.idx));
    return this.validEmailRows().filter((r) => matched.has(r.email.toLowerCase()) || repeated.has(r.idx)).length;
  });
  protected readonly reviewIsClean = computed(
    () => this.duplicateChoiceRowCount() === 0 && this.badEmailRows().length === 0,
  );

  protected readonly parsedTags = computed(() =>
    this.tagsText()
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0),
  );

  // --- Confirm & run ---
  protected readonly run = signal<RunState>({ status: 'idle' });
  /** An import was sent and, as far as we know, has not ended. Until then the file must not be sent again. */
  private readonly importActive = computed(() => ['running', 'still_running', 'no_answer'].includes(this.run().status));
  private pollHandle: ReturnType<typeof setTimeout> | undefined;
  /** Set when the page is left, so an upload or progress request that ends later starts nothing new. */
  private destroyed = false;

  /**
   * The exact row count the Confirm button and working-state sentence quote (spec §17).
   * Full-parse mode only — in preview mode the totals are counted server-side, so the
   * template never quotes this number there.
   */
  protected readonly finalRowCount = computed(() => this.importableRowCount() - this.missingRequiredRowCount());

  /** People on file, read for a plan with a contact limit. Undefined while unknown. */
  private readonly contactsOnFile = signal<number | undefined>(undefined);

  /**
   * Why this file does not fit the plan's contact limit, or null when it does or when that is not known
   * here (a large file, or a check that failed). The import job applies the same limit.
   */
  protected readonly contactLimitMessage = computed<string | null>(() => {
    const limit = contactLimitFor(this.user()?.tenant_plan);
    const onFile = this.contactsOnFile();
    if (limit === null || onFile === undefined || this.entity() !== 'people' || this.previewMode()) return null;
    const matching = this.duplicateDecision() === 'import_new' ? 0 : this.duplicateChoiceRowCount();
    if (matching === null) return null;
    const added = this.finalRowCount() - matching;
    if (added <= 0 || onFile + added <= limit) return null;
    return (
      `This file would bring you to ${formatNumber(onFile + added)} contacts, and the ` +
      `${planDisplayName(this.user()?.tenant_plan)} plan includes ${formatNumber(limit)}. Upgrade to ` +
      `${PLANS_BY_KEY.grassroots.name} for unlimited contacts, or import a smaller file.`
    );
  });

  /** Mapped field keys that put an address on a record — the ones that queue geocoding. */
  private static readonly ADDRESS_FIELDS = new Set([
    'street_num',
    'street1',
    'street2',
    'apt',
    'city',
    'state',
    'zip',
    'country',
  ]);

  /**
   * Whether the completion screen mentions address locating (Task J disclosure). Shown only
   * when this import actually mapped an address column (people/households create households
   * from addresses) AND the workspace has address locating, which comes with Movement and the Campaign add-on
   * (and is on in a demo workspace, matching the backend's geocode queue). Other workspaces get no note at all — their imports skip geocoding by design, and we don't
   * advertise the absence. Deliberately number-free: no user-facing copy states the daily
   * lookup budget's size.
   */
  protected readonly looksUpWhenOpened = computed(() => addressLookupTiming(this.user()) === 'when_opened');

  protected readonly showGeocodePacingNote = computed(() => {
    const entity = this.entity();
    if (entity !== 'people' && entity !== 'households') return false;
    const user = this.user();
    if (addressLookupTiming(user) === 'never') return false;
    return this.mapping().some((field) => ImportWizard.ADDRESS_FIELDS.has(field));
  });

  /** The file is on its way to the server. The import itself has not started, and closing the tab would stop it. */
  protected readonly uploading = signal(false);

  /** Rows handled so far, once the server has counted the rows of the file. */
  protected readonly rowsDone = signal<{ done: number; total: number } | undefined>(undefined);

  /** One line of "what the background job is doing" copy while the import runs. */
  protected readonly runningHint = computed(() => {
    const entity = this.entity();
    switch (entity) {
      case 'people':
        return 'Matching by email, merging duplicates and applying tags';
      case 'households':
        return 'Deduplicating by address, applying tags and queueing geocoding';
      case 'companies':
        return 'Creating companies and recording the import in history';
      case 'tasks':
        return 'Creating tasks and recording the import in history';
      default: {
        const _exhaustive: never = entity;
        return _exhaustive;
      }
    }
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.clearPoll();
    });
    warnBeforeTabCloses(() => this.hasUnsentFile());
    void this.loadExistingListNames();
  }

  /**
   * A file is chosen and not imported, also when its import failed: it can be tried again from here.
   * Leaving loses the file, the column mapping and the choices made.
   */
  private readonly hasUnsentFile = computed(
    () => this.fileName() !== null && ['idle', 'error'].includes(this.run().status),
  );

  public canDeactivate(): boolean | Promise<boolean> {
    if (!this.hasUnsentFile()) return true;
    return confirmDiscard(
      this.dialogs,
      `“${this.fileName()}” is not imported yet. The file and the choices you made for it will be lost.`,
    );
  }

  /** Switch record type — remaps the already-parsed headers with the new type's heuristic. */
  protected setEntity(type: ImportEntityType): void {
    if (this.entity() === type || this.importActive()) return;
    this.entity.set(type);
    this.mapping.set(autoMapHeaders(this.config(), this.headers()));
    this.duplicateDecision.set('merge');
    this.tagsText.set('');
    this.listName.set('');
    this.forgetConsent();
    this.forgetResults();
    // Keep the URL shareable/bookmarkable — grids deep-link here with ?type=.
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { ...keepSetup(this.router), type },
      replaceUrl: true,
    });
  }

  private async loadExistingListNames(): Promise<void> {
    try {
      const result = await this.listsService.getAll({ startRow: 0, endRow: MAX_PAGE_SIZE });
      const rows = (result?.rows ?? []) as Array<{ name?: string; is_dynamic?: boolean; object?: string }>;
      this.existingListNames.set(
        rows
          .filter((r) => !r.is_dynamic && r.object === 'people' && typeof r.name === 'string')
          .map((r) => r.name as string),
      );
    } catch {
      // Non-blocking — the list-name field still works as free text without suggestions.
    }
  }

  // --- Upload step ---

  protected onFilePicked(file: File): void {
    void this.readFile(file);
  }

  /** The line under the name of the chosen file. */
  protected readonly fileNote = computed(() => {
    const size = `${this.counted(this.rowCount(), 'row')} · ${this.counted(this.columnCount(), 'column')}`;
    return this.previewMode() ? `Previewing the first ${size}` : size;
  });

  /** A file is only mapped once this has answered, so that its columns can find the custom fields. */
  private readonly customFieldsReady = this.loadCustomFields();

  private async loadCustomFields(): Promise<void> {
    try {
      await this.customFields.load();
    } catch (err) {
      this.alerts.showError(
        getUserErrorMessage(err, 'We couldn’t load your custom fields. Refresh the page before you import into them.'),
      );
    }
  }

  private async readFile(file: File): Promise<void> {
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      this.alerts.showError(
        `That file is larger than the ${MAX_IMPORT_FILE_MB} MB import limit. ` +
          `Split it into smaller files and import them one at a time.`,
      );
      return;
    }
    this.parsing.set(true);
    this.fileName.set(file.name);
    this.sourceFile = file;
    const preview = file.size > FULL_PARSE_MAX_BYTES;
    this.previewMode.set(preview);
    try {
      // Preview mode reads only the head of the file; the server parses the whole
      // file during the import, so nothing is lost by not parsing it here.
      const text = preview ? await this.readPreviewText(file) : await this.readFileAsText(file, false);
      const { headers, rows } = await this.parseCsv(text);
      if (!preview && rows.length > this.maxRows()) {
        this.alerts.showError(this.overRowLimitMessage(rows.length));
        this.chooseAnotherFile();
        return;
      }
      await this.customFieldsReady;
      this.headers.set(headers);
      this.rawRows.set(preview ? rows.slice(0, PREVIEW_ROW_LIMIT) : rows);
      this.mapping.set(autoMapHeaders(this.config(), headers));
    } catch {
      this.alerts.showError(UNREADABLE_FILE);
      this.fileName.set(null);
      this.sourceFile = null;
    } finally {
      this.parsing.set(false);
    }
  }

  /**
   * Why a fully-parsed file was refused client-side. Plan-aware, matching the plan-gate
   * "guide, don't error" convention: a Free workspace is told which plan raises the limit;
   * a paid workspace already has the top limit, so splitting is the only path. The server's
   * counting pass enforces the same limit with the same framing for preview-mode files.
   */
  private overRowLimitMessage(rowCount: number): string {
    const limit = this.maxRows();
    const paidLimit = PLANS_BY_KEY.grassroots.importRowsPerFile;
    if (limit < paidLimit) {
      return (
        `That file has ${formatNumber(rowCount)} rows and imports on the ${PLANS_BY_KEY.free.name} plan are ` +
        `capped at ${formatNumber(limit)} rows per file. The ${PLANS_BY_KEY.grassroots.name} plan raises this ` +
        `to ${formatNumber(paidLimit)} rows per file. You can also split the file and import the parts one at a time.`
      );
    }
    return (
      `That file has ${formatNumber(rowCount)} rows and imports are capped at ${formatNumber(limit)} rows ` +
      `per file. Split it into smaller files and import them one at a time.`
    );
  }

  /**
   * The text of a file. The import job reads the same file with `decodeCsvBytes`, so this does too when
   * the browser's own reading, which knows UTF-8 and UTF-16, meets a byte that it cannot read.
   */
  private async readFileAsText(file: Blob, cutOff: boolean): Promise<string> {
    const text = await this.readBlob((reader) => reader.readAsText(file));
    if (typeof text === 'string' && !text.includes(UNREADABLE_CHARACTER)) return text;
    const bytes = await this.readBlob((reader) => reader.readAsArrayBuffer(file));
    if (!(bytes instanceof ArrayBuffer)) return '';
    return withoutByteOrderMark(decodeCsvBytes(new Uint8Array(bytes), { cutOff }));
  }

  private readBlob(start: (reader: FileReader) => void): Promise<FileReader['result']> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error ?? new Error(UNREADABLE_FILE));
      start(reader);
    });
  }

  /**
   * The file's head as text, cut at the last complete record so no partial row reaches the
   * parser. "Complete" is quote-aware: a newline inside an open quoted field is field content,
   * not a record boundary, so cutting there would split the record into garbage. The cut lands
   * on the last newline OUTSIDE quotes, dropping the trailing incomplete record whole.
   */
  private async readPreviewText(file: File): Promise<string> {
    const head = await this.readFileAsText(file.slice(0, PREVIEW_HEAD_BYTES), true);
    const lastNewline = this.lastUnquotedNewline(head);
    return lastNewline > 0 ? head.slice(0, lastNewline) : head;
  }

  /**
   * Index of the last newline that is not inside a quoted CSV field, or -1. A plain quote
   * toggle is enough: an escaped quote (`""`) toggles twice with no newline between, so the
   * in/out state at every newline is still correct.
   */
  private lastUnquotedNewline(text: string): number {
    let inQuotes = false;
    let last = -1;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === '\n' && !inQuotes) last = i;
    }
    return last;
  }

  /** Reuses the shared CSV/TSV parsing worker (libs/uxcommon/components/csv-import) — no second parser. */
  private parseCsv(text: string): Promise<{ headers: string[]; rows: string[][] }> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(
        new URL('../../../../../../../libs/uxcommon/src/components/csv-import/csv.worker.ts', import.meta.url),
        { type: 'module' },
      );
      worker.onmessage = (e: MessageEvent) => {
        const data = e.data as {
          type: string;
          headers?: string[];
          rows?: string[][];
        };
        worker.terminate();
        if (data.type === 'result') {
          resolve({ headers: data.headers ?? [], rows: data.rows ?? [] });
        } else {
          reject(new Error(UNREADABLE_FILE));
        }
      };
      worker.onerror = () => {
        worker.terminate();
        reject(new Error(UNREADABLE_FILE));
      };
      worker.postMessage({ type: 'parse', text });
    });
  }

  protected counted(count: number, noun: string): string {
    return countOf(count, noun);
  }

  protected chooseAnotherFile(): void {
    this.fileName.set(null);
    this.sourceFile = null;
    this.previewMode.set(false);
    this.headers.set([]);
    this.rawRows.set([]);
    this.mapping.set([]);
    this.forgetConsent();
    this.forgetResults();
  }

  /** The duplicates found and the result shown belong to one file and one record type. */
  private forgetResults(): void {
    this.duplicateCheckGuard.begin(); // a check that is still running is about the previous file
    this.duplicateMatches.set([]);
    this.duplicateCheck.set('not_run');
    this.run.set({ status: 'idle' });
  }

  protected sampleValues(headerIdx: number): string {
    return this.rawRows()
      .slice(0, 2)
      .map((row) => row[headerIdx])
      .filter((v) => !!v)
      .join(', ');
  }

  // --- Step navigation ---

  protected goToStep(target: WizardStep): void {
    if (target === this.step()) return;
    if (target === 'review') void this.goToReview();
    else this.step.set(target);
  }

  private async loadContactsOnFile(): Promise<void> {
    if (this.entity() !== 'people' || contactLimitFor(this.user()?.tenant_plan) === null) return;
    try {
      this.contactsOnFile.set(await this.personsService.count());
    } catch {
      this.contactsOnFile.set(undefined); // The import job checks the limit too.
    }
  }

  protected async goToReview(): Promise<void> {
    void this.loadContactsOnFile();
    void this.checkSubscribers();
    const isCurrent = this.duplicateCheckGuard.begin();
    this.step.set('review');
    this.duplicateMatches.set([]);
    this.duplicateCheck.set('not_run');
    if (!this.config().supportsEmailReview || this.previewMode()) {
      // Preview mode: the file is too big to scan in the browser, so the pre-check is skipped.
      // The Review step says so; the import itself still applies the duplicate decision.
      return;
    }
    this.duplicateCheck.set('running');
    using _ = this._duplicateCheck.begin();

    const emails = [...new Set(this.validEmailRows().map((r) => r.email.toLowerCase()))];
    const matches: DuplicateMatch[] = [];
    let failed = false;
    // The backend caps checkDuplicateEmails input at 2,000 — chunk so files with more unique
    // emails than that still get checked, instead of guaranteeing the request fails.
    for (let i = 0; i < emails.length; i += DUPLICATE_CHECK_BATCH_SIZE) {
      const batch = emails.slice(i, i + DUPLICATE_CHECK_BATCH_SIZE);
      try {
        matches.push(...(await this.personsService.checkDuplicateEmails(batch)));
      } catch {
        // A partial result would misreport which emails are clean, so on any batch failure
        // the whole check is treated as not having run — see duplicateCheckFailed.
        failed = true;
        break;
      }
      if (!isCurrent()) return;
    }
    if (!isCurrent()) return;
    this.duplicateMatches.set(failed ? [] : matches);
    this.duplicateCheck.set(failed ? 'failed' : 'complete');
  }

  protected setDuplicateDecision(decision: DuplicateDecision): void {
    this.duplicateDecision.set(decision);
    void this.checkSubscribers(); // Rows that are skipped or imported as new subscribe nobody.
  }

  protected setEmailConsent(agreed: boolean): void {
    this.emailConsent.set(agreed);
    if (!agreed) this.emailConsentConfirmed.set(false);
    void this.checkSubscribers();
  }

  /** The answer is about the people of one file, so another file must be asked about again. */
  private forgetConsent(): void {
    this.emailConsent.set(false);
    this.emailConsentConfirmed.set(false);
    this.subscriberCheckGuard.begin();
    this.subscriberCheck.set({ status: 'not_run' });
  }

  /** Works out what subscribing everyone in the file does to the price. */
  protected async checkSubscribers(): Promise<void> {
    const isCurrent = this.subscriberCheckGuard.begin();
    if (!this.subscribes()) {
      this.subscriberCheck.set({ status: 'not_run' });
      return;
    }
    this.subscriberCheck.set({ status: 'running' });
    try {
      const emails = await this.emailsInFile();
      const allowance = await this.personsService.getSubscriberAllowance();
      let added = 0;
      for (let i = 0; i < emails.length && isCurrent(); i += SUBSCRIBER_CHECK_BATCH_SIZE) {
        const batch = emails.slice(i, i + SUBSCRIBER_CHECK_BATCH_SIZE);
        added += await this.personsService.countNewSubscribers(batch, this.duplicateDecision());
      }
      if (isCurrent()) this.subscriberCheck.set({ status: 'complete', note: subscriberPriceNote(allowance, added) });
    } catch {
      if (isCurrent()) this.subscriberCheck.set({ status: 'failed' });
    }
  }

  /**
   * The different valid addresses in the whole file. A large file is read in full for this, although its
   * other checks are left to the server: it is the one that can raise the price the most.
   */
  private async emailsInFile(): Promise<string[]> {
    const file = this.sourceFile;
    if (!this.previewMode() || !file) {
      return [...new Set(this.validEmailRows().map((row) => row.email.toLowerCase()))];
    }
    const columns = this.mapping().flatMap((field, idx) => (field === 'email' ? [idx] : []));
    const { rows } = await this.parseCsv(await this.readFileAsText(file, false));
    const emails = new Set<string>();
    for (const row of rows) {
      // The first column with a value wins, as in `mappedRows`.
      const value = columns.map((idx) => withoutFormulaGuard((row[idx] ?? '').trim()).trim()).find((cell) => !!cell);
      if (value && emailSchema.safeParse(value).success) emails.add(value.toLowerCase());
    }
    return [...emails];
  }

  protected setMapping(headerIdx: number, field: string): void {
    const next = [...this.mapping()];
    next[headerIdx] = field;
    this.mapping.set(next);
  }

  // --- Confirm & run ---

  protected async runImport(): Promise<void> {
    if (this.importActive() || this.contactLimitMessage() || this.consentIncomplete()) return;
    const file = this.sourceFile;
    if (!file) {
      this.run.set({ status: 'error', message: 'The file is no longer available. Start over and pick it again.' });
      return;
    }
    this.rowsDone.set(undefined);
    this.run.set({ status: 'running' });
    let askedToStart = false;
    try {
      // Both parse modes send the ORIGINAL file: PUT it to blob storage, then hand the
      // server the signed handle plus the column mapping. The server parses, validates,
      // counts and skips — no rows travel in the mutation body.
      this.uploading.set(true);
      const uploadHandle = await this.uploadSourceFile(file).finally(() => this.uploading.set(false));
      askedToStart = true;
      const result =
        this.entity() === 'people' ? await this.importPeople(uploadHandle) : await this.importSimple(uploadHandle);

      if (result.import_id) {
        this.importWatch.started(result.import_id);
        if (this.previewMode()) {
          // Big files can take minutes — don't hold the user hostage in the wizard.
          // The imports history page narrates live progress from here on.
          this.alerts.showSuccess('Your import is running. Progress appears on the imports page.');
          if (this.destroyed || (await this.openHistory())) return;
        }
        await this.pollUntilDone(result.import_id, Date.now());
      } else {
        // Nothing importable — the backend already reported the terminal state synchronously.
        this.run.set({
          status: 'done',
          inserted: result.inserted,
          merged: 0,
          skipped: result.skipped,
          errors: result.errors,
          tag: result.tag,
          importId: null,
        });
      }
    } catch (err) {
      if (askedToStart && isServerUnreachable(err)) {
        this.run.set({ status: 'no_answer' });
        return;
      }
      const message = getUserErrorMessage(err, 'We couldn’t start the import. Try again.');
      this.run.set({ status: 'error', message });
    }
  }

  /**
   * PUT the original file to blob storage via a short-lived SAS URL minted by
   * `imports.getUploadUrl`, and return the signed handle the import mutation needs.
   * Same direct-upload pattern as files/boundaries — the bytes never travel through tRPC.
   */
  private async uploadSourceFile(file: File): Promise<string> {
    const contentType = file.type || 'text/csv';
    const { uploadUrl, uploadHandle } = await this.importsService.getUploadUrl(file.name, contentType);
    const response = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'x-ms-blob-type': 'BlockBlob', 'Content-Type': contentType },
      body: file,
    });
    if (!response.ok) {
      const message = `We couldn’t upload the file (error ${response.status}). Check your connection and try again.`;
      this.alerts.showError(message);
      throw new Error(message);
    }
    return uploadHandle;
  }

  /**
   * The wizard's per-column mapping as the payload shape: stringified 0-based column index →
   * field key, only for columns actually mapped to a field. Validated against the entity's
   * shared mapping schema so a drift between the wizard's field lists and the row schemas
   * fails loudly here instead of silently 400ing at the server.
   */
  private mappingPayload<T>(schema: {
    safeParse: (value: unknown) => { success: true; data: T } | { success: false };
  }): T {
    const built: Record<string, string> = {};
    this.mapping().forEach((field, idx) => {
      if (field) built[String(idx)] = field;
    });
    const parsed = schema.safeParse(built);
    if (!parsed.success) {
      throw new Error('The column mapping is not valid. Go back to Map columns and re-check each column.');
    }
    return parsed.data;
  }

  /** People import — duplicate decision, tags and list travel with the upload handle. */
  private async importPeople(uploadHandle: string): Promise<{
    import_id: string | null;
    inserted: number;
    skipped: number;
    errors: number;
    tag: string | null;
  }> {
    const result = await this.personsService.import({
      upload_handle: uploadHandle,
      mapping: this.mappingPayload(PersonsImportMappingObj),
      tags: this.parsedTags(),
      file_name: this.fileName() ?? undefined,
      duplicate_decision: this.duplicateDecision(),
      list_name: this.listName().trim() || undefined,
      email_consent_confirmed: this.subscribes() && this.emailConsentConfirmed(),
    });
    return {
      import_id: result?.import_id ?? null,
      inserted: result?.inserted ?? 0,
      skipped: result?.skipped ?? 0,
      errors: result?.errors ?? 0,
      tag: result?.tag ?? null,
    };
  }

  /** Companies / households / tasks import — upload handle + mapping, plus the entity's extras. */
  private async importSimple(uploadHandle: string): Promise<{
    import_id: string | null;
    inserted: number;
    skipped: number;
    errors: number;
    tag: string | null;
  }> {
    const file_name = this.fileName() ?? undefined;
    const entity = this.entity();
    switch (entity) {
      case 'companies': {
        const result = await this.companiesService.import({
          upload_handle: uploadHandle,
          mapping: this.mappingPayload(CompaniesImportMappingObj),
          file_name,
        });
        return {
          import_id: result?.import_id ?? null,
          inserted: 0,
          skipped: result?.skipped ?? 0,
          errors: 0,
          tag: null,
        };
      }
      case 'households': {
        const result = await this.householdsService.import({
          upload_handle: uploadHandle,
          mapping: this.mappingPayload(HouseholdsImportMappingObj),
          tags: this.parsedTags(),
          file_name,
        });
        return {
          import_id: result?.import_id ?? null,
          inserted: 0,
          skipped: result?.skipped ?? 0,
          errors: 0,
          tag: null,
        };
      }
      case 'tasks': {
        const result = await this.tasksService.import({
          upload_handle: uploadHandle,
          mapping: this.mappingPayload(TasksImportMappingObj),
          file_name,
        });
        return {
          import_id: result?.import_id ?? null,
          inserted: 0,
          skipped: result?.skipped ?? 0,
          errors: 0,
          tag: null,
        };
      }
      case 'people':
        throw new Error('People imports go through importPeople()');
      default: {
        const _exhaustive: never = entity;
        throw new Error(`Unhandled import type: ${String(_exhaustive)}`);
      }
    }
  }

  private async pollUntilDone(importId: string, startedAt: number): Promise<void> {
    this.clearPoll();
    if (this.destroyed) return;
    try {
      const list = await this.importsService.list({ silent: true });
      this.importWatch.observe(list ?? []);
      const record = (list ?? []).find((item) => String(item.id) === String(importId));

      if (record?.status === 'completed') {
        this.run.set({
          status: 'done',
          inserted: record.insertedCount,
          merged: record.mergedCount,
          skipped: record.skippedCount,
          errors: record.errorCount,
          tag: record.tagName,
          importId,
        });
        return;
      }
      if (record?.status === 'failed') {
        this.run.set({ status: 'error', message: record.errorMessage || 'We couldn’t finish the import. Try again.' });
        return;
      }
      if (record && record.rowCount > 0) {
        this.rowsDone.set({
          done: record.insertedCount + record.skippedCount + record.errorCount,
          total: record.rowCount,
        });
      }
    } catch {
      // Transient — ask again below.
    }
    if (this.destroyed) return;
    const takesLong = Date.now() - startedAt > POLL_TIMEOUT_MS;
    if (takesLong) this.run.set({ status: 'still_running' });
    this.pollHandle = setTimeout(
      () => void this.pollUntilDone(importId, startedAt),
      takesLong ? SLOW_POLL_INTERVAL_MS : POLL_INTERVAL_MS,
    );
  }

  private clearPoll(): void {
    if (this.pollHandle) {
      clearTimeout(this.pollHandle);
      this.pollHandle = undefined;
    }
  }

  protected startOver(): void {
    this.clearPoll();
    this.chooseAnotherFile();
    this.duplicateDecision.set('merge');
    this.tagsText.set('');
    this.listName.set('');
    this.step.set('upload');
  }

  protected viewImported(): void {
    const run = this.run();
    // Every people import gets a tag of its own, so the grid can show exactly those people.
    const tag = this.entity() === 'people' && run.status === 'done' ? run.tag : null;
    void this.router.navigate([this.config().viewRoute], {
      queryParams: { ...keepSetup(this.router), ...(tag ? { tag } : {}) },
    });
  }

  /** False when the page did not open. The import runs all the same, so that is not a failed import. */
  private async openHistory(): Promise<boolean> {
    try {
      return await this.router.navigate(['/imports'], { queryParams: keepSetup(this.router) });
    } catch {
      return false;
    }
  }

  protected backToHistory(): void {
    void this.router.navigate(['/imports'], { queryParams: keepSetup(this.router) });
  }
}
