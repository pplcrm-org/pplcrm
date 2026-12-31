import { provideCustomFields } from '@frontend/testing/custom-fields';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, DefaultUrlSerializer, Router, convertToParamMap } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { signal } from '@angular/core';

import { MAX_IMPORT_FILE_BYTES, importRowLimitFor } from '@common';
import { TRPCClientError } from '@trpc/client';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { MANY_LISTS, answerWithManyLists } from '@frontend/testing/many-lists';
import { AuthService } from '../../../auth/auth-service';
import { NoReplyError } from '../../../services/api/api-error';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { ImportWizard } from './import-wizard';
import { ImportsService } from '../services/imports-service';
import { CompaniesService } from '../../companies/services/companies-service';
import { HouseholdsService } from '../../households/services/households-service';
import { ListsService } from '../../lists/services/lists-service';
import { PersonsService } from '../../persons/services/persons-service';
import { TasksService } from '../../tasks/services/tasks-service';

/** Minimal CSV splitter mirroring libs/uxcommon's csv.worker.ts header/row shape, used to stub `parseCsv`. */
function splitCsv(text: string): { headers: string[]; rows: string[][] } {
  const [headerLine, ...dataLines] = text.trim().split('\n');
  const headers = headerLine.split(',');
  const rows = dataLines.filter((l) => l.trim().length > 0).map((line) => line.split(','));
  return { headers, rows };
}

/** A CSV File whose reported byte size can be forced, to steer the wizard's parse-mode decision. */
function makeCsvFile(text: string, name = 'canvass-signups.csv', sizeBytes?: number): File {
  const file = new File([text], name, { type: 'text/csv' });
  if (sizeBytes !== undefined) {
    Object.defineProperty(file, 'size', { value: sizeBytes });
  }
  return file;
}

/** Just over the wizard's 2 MiB full-parse threshold, so the file lands in preview mode. */
const PREVIEW_MODE_SIZE = 3 * 1024 * 1024;

describe('ImportWizard', () => {
  let component: ImportWizard;
  let fixture: ComponentFixture<ImportWizard>;
  let mockPersonsSvc: any;
  let mockCompaniesSvc: any;
  let mockHouseholdsSvc: any;
  let mockTasksSvc: any;
  let mockImportsSvc: any;
  let mockListsSvc: any;
  let mockAlertSvc: any;
  let mockRouter: any;
  let fetchMock: ReturnType<typeof vi.fn>;
  let queryParams: Record<string, string>;
  /** The signed-in user the wizard reads `tenant_plan` from — per-plan row limit mirror. */
  let userSignal: ReturnType<typeof signal<{ tenant_plan?: string; tenant_campaign_addon?: boolean } | null>>;
  let mockAuthSvc: any;

  beforeEach(() => {
    queryParams = {};
    userSignal = signal<{ tenant_plan?: string; tenant_campaign_addon?: boolean } | null>({ tenant_plan: 'free' });
    mockAuthSvc = { getUserSignal: vi.fn(() => userSignal) };
    mockPersonsSvc = {
      count: vi.fn().mockResolvedValue(0),
      checkDuplicateEmails: vi.fn().mockResolvedValue([]),
      getSubscriberAllowance: vi
        .fn()
        .mockResolvedValue({ plan: 'grassroots', subscribers: 0, paidQuantity: 1, interval: 'month' }),
      countNewSubscribers: vi.fn(async (emails: string[]) => emails.length),
      import: vi.fn().mockResolvedValue({ import_id: 'imp-1', status: 'pending' }),
    };
    mockCompaniesSvc = { import: vi.fn().mockResolvedValue({ import_id: 'imp-1', status: 'pending' }) };
    mockHouseholdsSvc = { import: vi.fn().mockResolvedValue({ import_id: 'imp-1', status: 'pending' }) };
    mockTasksSvc = { import: vi.fn().mockResolvedValue({ import_id: 'imp-1', status: 'pending' }) };
    mockImportsSvc = {
      getUploadUrl: vi.fn().mockResolvedValue({ uploadUrl: 'https://blob.example/sas', uploadHandle: 'handle-1' }),
      list: vi.fn().mockResolvedValue([
        {
          id: 'imp-1',
          status: 'completed',
          insertedCount: 2,
          mergedCount: 0,
          skippedCount: 0,
          errorCount: 0,
          tagName: 'Imported-20260101-0000',
          errorMessage: null,
        },
      ]),
    };
    mockListsSvc = {
      getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
    };
    mockAlertSvc = { showError: vi.fn(), showSuccess: vi.fn() };
    mockRouter = {
      navigate: vi.fn().mockResolvedValue(true),
      url: '/imports/new',
      parseUrl: (url: string) => new DefaultUrlSerializer().parse(url),
    };
    // The SAS PUT goes through fetch, never through tRPC — stub it globally.
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 201 });
    vi.stubGlobal('fetch', fetchMock);
  });

  async function createComponent(): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [ImportWizard],
      providers: [
        provideCustomFields(),
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: CompaniesService, useValue: mockCompaniesSvc },
        { provide: HouseholdsService, useValue: mockHouseholdsSvc },
        { provide: TasksService, useValue: mockTasksSvc },
        { provide: ImportsService, useValue: mockImportsSvc },
        { provide: ListsService, useValue: mockListsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(queryParams) } } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ImportWizard);
    component = fixture.componentInstance;
  }

  afterEach(() => {
    fixture?.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Stub the private parseCsv (the shared uxcommon Worker isn't available in jsdom) then upload a file through the real handler. */
  async function uploadFile(text: string, sizeBytes?: number): Promise<void> {
    (component as any).parseCsv = vi.fn().mockResolvedValue(splitCsv(text));
    const file = makeCsvFile(text, 'canvass-signups.csv', sizeBytes);
    component['onFilePicked'](file);
    await flushAsync();
  }

  async function uploadSampleFile(sizeBytes?: number): Promise<void> {
    await uploadFile('First Name,Email\nAmira,amira@example.com\nDana,dana@example.com\n', sizeBytes);
  }

  async function flushAsync(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  describe('asking whether the people agreed to get email', () => {
    const sent = () => mockPersonsSvc.import.mock.calls[0]?.[0];

    async function toReview(sizeBytes?: number): Promise<void> {
      await createComponent();
      await uploadSampleFile(sizeBytes);
      component['goToStep']('review');
      await flushAsync();
      fixture.detectChanges();
    }

    it('imports contacts only unless the user says yes, and asks nothing about the price', async () => {
      await toReview();
      expect(fixture.nativeElement.textContent).toContain('Did these people agree to get email from you?');
      await component['runImport']();
      expect(sent().email_consent_confirmed).toBe(false);
      expect(mockPersonsSvc.countNewSubscribers).not.toHaveBeenCalled();
    });

    it('does not ask when the file has no email column', async () => {
      await createComponent();
      await uploadFile('First Name\nAmira\n');
      component['goToStep']('review');
      await flushAsync();
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).not.toContain('Did these people agree');
    });

    it('after yes, waits for the tick and the price before it subscribes anyone', async () => {
      await toReview();
      component['setEmailConsent'](true);
      await flushAsync();
      await component['runImport']();
      expect(sent()).toBeUndefined();

      component['emailConsentConfirmed'].set(true);
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('This adds 2 email subscribers.');
      await component['runImport']();
      expect(sent().email_consent_confirmed).toBe(true);
    });

    it('stops when the price is not known, and goes on after another try', async () => {
      mockPersonsSvc.getSubscriberAllowance.mockRejectedValueOnce(new Error('offline'));
      await toReview();
      component['setEmailConsent'](true);
      component['emailConsentConfirmed'].set(true);
      await flushAsync();
      expect(component['subscriberCheckFailed']()).toBe(true);
      expect(component['consentIncomplete']()).toBe(true);
      await component['checkSubscribers']();
      expect(component['consentIncomplete']()).toBe(false);
    });

    it('reads a large file in full, which can raise the price the most', async () => {
      await toReview(PREVIEW_MODE_SIZE);
      const rows = Array.from({ length: 6000 }, (_, i) => ['P', `P${i}@example.com`]);
      (component as any).parseCsv = vi
        .fn()
        .mockResolvedValue({ headers: [], rows: [...rows, ['P', 'p0@example.com']] });
      component['setEmailConsent'](true);
      await flushAsync();
      expect(mockPersonsSvc.countNewSubscribers).toHaveBeenCalledTimes(2);
      expect(component['subscriberNote']()?.kind).toBe('raises');
      expect(component['subscriberNote']()?.text).toContain('This adds 6,000 email subscribers.');
    });

    it('asks again about another file, and counts again after another choice about duplicates', async () => {
      await toReview();
      component['setEmailConsent'](true);
      component['emailConsentConfirmed'].set(true);
      component['setDuplicateDecision']('skip');
      await flushAsync();
      expect(mockPersonsSvc.countNewSubscribers).toHaveBeenLastCalledWith(expect.any(Array), 'skip');
      component['chooseAnotherFile']();
      expect(component['emailConsent']()).toBe(false);
      expect(component['emailConsentConfirmed']()).toBe(false);
    });
  });

  // UX-18. Leaving the page lost the file, the column mapping and the choices without a question.
  describe('leaving the wizard', () => {
    it('leaves without a question before a file is chosen', async () => {
      await createComponent();
      expect(component.canDeactivate()).toBe(true);
    });

    it('asks once a file is chosen, and names it', async () => {
      await createComponent();
      await uploadSampleFile();
      const confirm = vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockResolvedValue(false);
      expect(await component.canDeactivate()).toBe(false);
      expect(confirm.mock.calls[0]?.[0].message).toContain('canvass-signups.csv');
    });

    it('asks after an import that failed, because the file can still be tried again', async () => {
      await createComponent();
      await uploadSampleFile();
      component['run'].set({ status: 'error', message: 'Server exploded' });
      vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockResolvedValue(false);
      expect(await component.canDeactivate()).toBe(false);
    });

    it('does not ask once the import has started', async () => {
      await createComponent();
      await uploadSampleFile();
      component['run'].set({ status: 'running' });
      expect(component.canDeactivate()).toBe(true);
    });
  });

  describe('what the wizard says about the file', () => {
    const text = (): string => {
      fixture.detectChanges();
      return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    };

    it('says that it is reading the file, not that the file has 0 rows', async () => {
      await createComponent();
      let answer: (parsed: unknown) => void = () => undefined;
      (component as any).parseCsv = () => new Promise((resolve) => (answer = resolve));
      void component['readFile'](makeCsvFile('Email\na@example.com\n', 'signups.csv'));
      await flushAsync();
      expect(text()).toContain('Reading signups.csv…');
      expect(text()).not.toContain('0 rows');

      answer(splitCsv('Email\na@example.com\n'));
      await flushAsync();
      expect(text()).toMatch(/signups\.csv\s*1 row · 1 column/);
      expect(text()).not.toContain('Reading signups.csv');
    });

    it('says why a file without rows cannot be continued with', async () => {
      await createComponent();
      await uploadFile('First Name,Email\n');
      expect(text()).toContain('This file has no rows under its headings. Choose another file.');
    });

    it('says why the review cannot be opened when no column is mapped', async () => {
      await createComponent();
      await uploadFile('Colour\nred\n');
      component['goToStep']('map');
      expect(text()).toContain('Choose a field for at least one column to continue.');
    });

    it('names what the rows that will be skipped are missing', async () => {
      queryParams = { type: 'companies' };
      await createComponent();
      await uploadFile('Name,Website\nAcme,a.example\n,b.example\n,c.example\n');
      component['goToStep']('review');
      expect(text()).toMatch(/2 rows have no [a-z ]*name and will be skipped/);
      component['goToStep']('confirm');
      expect(text()).toMatch(/2 rows have no [a-z ]*name and will be skipped/);
    });
  });

  it('starts on the upload step importing people by default', async () => {
    await createComponent();
    expect(component['step']()).toBe('upload');
    expect(component['rowCount']()).toBe(0);
    expect(component['entity']()).toBe('people');
  });

  it('preselects the record type from the ?type= query param', async () => {
    queryParams = { type: 'companies' };
    await createComponent();
    expect(component['entity']()).toBe('companies');
  });

  it('falls back to people for an unknown ?type= value', async () => {
    queryParams = { type: 'donuts' };
    await createComponent();
    expect(component['entity']()).toBe('people');
  });

  it('parses an uploaded CSV into headers/rows and auto-maps recognizable columns', async () => {
    await createComponent();
    await uploadSampleFile();

    expect(component['headers']()).toEqual(['First Name', 'Email']);
    expect(component['rowCount']()).toBe(2);
    expect(component['mapping']()).toEqual(['first_name', 'email']);
    expect(component['previewMode']()).toBe(false);
  });

  it('rejects a file over the 50 MB limit at step 1 with a plain error and no state change', async () => {
    await createComponent();
    await uploadSampleFile(MAX_IMPORT_FILE_BYTES + 1);

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(expect.stringContaining('50 MB'));
    expect(component['fileName']()).toBeNull();
    expect(component['rowCount']()).toBe(0);
  });

  describe('a file with two columns of the same heading', () => {
    /** The value the import job stores: it reads by column index, and the first filled column of a field wins. */
    const asTheServerReads = (cells: string[]): Record<string, string> => {
      const out: Record<string, string> = {};
      component['mapping']().forEach((field, idx) => {
        const value = (cells[idx] ?? '').trim();
        if (field && value && !(field in out)) out[field] = value;
      });
      return out;
    };

    it.each([
      ['the first', ['Amira', 'amira@example.com', '']],
      ['the second', ['Amira', '', 'amira@example.com']],
      ['each', ['Amira', 'amira@example.com', 'work@example.com']],
    ])('shows and checks the email address that the server stores when %s is filled', async (_which, cells) => {
      await createComponent();
      await uploadFile(`First Name,Email,Email\n${cells.join(',')}\n`);
      expect(component['mapping']()).toEqual(['first_name', 'email', 'email']);
      expect(component['mappedRows']()).toEqual([asTheServerReads(cells)]);
      expect(component['sampleValues'](1)).toBe(cells[1]);
      expect(component['sampleValues'](2)).toBe(cells[2]);
    });
  });

  describe('a file that holds one email address twice', () => {
    const FILE = 'First Name,Email\nAnn,home@example.com\nBob,HOME@example.com\nCy,cy@example.com\n';
    const reviewText = async (): Promise<string> => {
      await component['goToReview']();
      await flushAsync();
      fixture.detectChanges();
      return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    };

    it('says so and offers the choice, instead of saying that there are no duplicates', async () => {
      await createComponent();
      await uploadFile(FILE);
      const text = await reviewText();
      expect(text).not.toContain('No duplicate emails');
      expect(text).toContain('1 row repeats an email address of an earlier row in this file');
      expect(text).toContain('Skip the 1 duplicate row');
      expect(text).toContain('Creates 1 duplicate to resolve later');
    });

    it('counts a row once when it also matches a person already in the workspace', async () => {
      mockPersonsSvc.checkDuplicateEmails.mockResolvedValue([
        { email: 'home@example.com', person_id: '9', name: 'Ann Lee', slug: null },
      ]);
      await createComponent();
      await uploadFile(FILE);
      const text = await reviewText();
      expect(text).toContain('2 rows match people you already have');
      expect(text).toContain('Skip the 2 duplicate rows');
    });

    it('still says that a file without duplicates has none', async () => {
      await createComponent();
      await uploadFile('First Name,Email\nAnn,ann@example.com\nBob,bob@example.com\n');
      const text = await reviewText();
      expect(text).toContain('No duplicate emails and no email problems found in this file.');
      expect(text).not.toContain('Merge into existing');
    });

    it('offers the choice without a count when the check failed', async () => {
      mockPersonsSvc.checkDuplicateEmails.mockRejectedValue(new Error('offline'));
      await createComponent();
      await uploadFile(FILE);
      const text = await reviewText();
      expect(text).toContain('Skip duplicate rows');
      expect(text).toContain('Merge into existing');
    });
  });

  describe('the columns of an exported file', () => {
    it('imports the parts of a name and an address, not the text put together from them', async () => {
      await createComponent();
      await uploadFile(
        'name,first_name,last_name,address,street_num,apt,street1,city,email\n' +
          'Ada Lovelace,Ada,Lovelace,Apt 4 12 Elm St Ottawa,12,4,Elm St,Ottawa,ada@example.com\n',
      );
      expect(component['mapping']()[0]).toBe('');
      expect(component['mapping']()[3]).toBe('');
      expect(component['mappedRows']()).toEqual([
        {
          first_name: 'Ada',
          last_name: 'Lovelace',
          street_num: '12',
          apt: '4',
          street1: 'Elm St',
          city: 'Ottawa',
          email: 'ada@example.com',
        },
      ]);
    });

    it('still reads a Name and an Address column that are the only ones', async () => {
      await createComponent();
      await uploadFile('Name,Last name,Address\nAda,Lovelace,12 Elm St\n');
      expect(component['mapping']()).toEqual(['first_name', 'last_name', 'street1']);
      component['setEntity']('companies');
      expect(component['mapping']()[0]).toBe('name');
    });
  });

  describe('the encoding of the file', () => {
    /** The text that reaches the parser for a file of these bytes. */
    async function parsedText(bytes: Uint8Array<ArrayBuffer>, sizeBytes?: number): Promise<string> {
      await createComponent();
      const parseCsv = vi.fn().mockResolvedValue({ headers: ['First Name'], rows: [['x']] });
      (component as any).parseCsv = parseCsv;
      const file = new File([bytes], 'people.csv', { type: 'text/csv' });
      if (sizeBytes !== undefined) Object.defineProperty(file, 'size', { value: sizeBytes });
      component['onFilePicked'](file);
      await vi.waitFor(() => expect(parseCsv).toHaveBeenCalled());
      return String(parseCsv.mock.calls[0]?.[0]);
    }
    const TEXT = 'First Name\nJos\u00e9\n';
    const windows1252 = Uint8Array.from(TEXT, (character) => character.charCodeAt(0));

    it('reads the Windows encoding that Excel writes for its plain CSV choice', async () => {
      expect(await parsedText(windows1252)).toBe(TEXT);
    });

    it('reads the head of a large file in that encoding', async () => {
      expect(await parsedText(windows1252, PREVIEW_MODE_SIZE)).toBe(TEXT.trimEnd());
    });

    it('reads UTF-8', async () => {
      expect(await parsedText(new TextEncoder().encode(TEXT))).toBe(TEXT);
    });
  });

  /** Upload a stubbed-parse file with exactly `rowCount` data rows through the real handler. */
  async function uploadParsedRows(rowCount: number): Promise<void> {
    const rows = Array.from({ length: rowCount }, (_, i) => [`P${i}`, '']);
    (component as any).parseCsv = vi.fn().mockResolvedValue({ headers: ['First Name', 'Email'], rows });
    component['onFilePicked'](makeCsvFile('First Name,Email\n'));
    await flushAsync();
  }

  describe('the contact limit of the Free plan', () => {
    /** Opens the last step with a file of two people, `onFile` people already being there. */
    async function openConfirm(onFile: number): Promise<void> {
      mockPersonsSvc.count.mockResolvedValue(onFile);
      await createComponent();
      await uploadSampleFile();
      await component['goToReview']();
      await flushAsync();
      component['goToStep']('confirm');
      fixture.detectChanges();
    }

    it('stops an import that would go over it, before the file is uploaded', async () => {
      await openConfirm(9_999);
      expect(fixture.nativeElement.textContent).toContain('This file would bring you to 10,001 contacts');
      await component['runImport']();
      expect(mockImportsSvc.getUploadUrl).not.toHaveBeenCalled();
    });

    it('counts only the people the file adds', async () => {
      mockPersonsSvc.checkDuplicateEmails.mockResolvedValue([{ email: 'amira@example.com' }]);
      await openConfirm(9_999);
      expect(component['contactLimitMessage']()).toBeNull();
      component['duplicateDecision'].set('import_new');
      expect(component['contactLimitMessage']()).toContain('10,001');
    });

    it('does not hold for a paid plan', async () => {
      userSignal.set({ tenant_plan: 'grassroots' });
      await openConfirm(50_000);
      expect(component['contactLimitMessage']()).toBeNull();
    });
  });

  it('rejects a Free-plan file over 5,000 rows, naming the limit and the plan that raises it', async () => {
    await createComponent();
    await uploadParsedRows(importRowLimitFor('free') + 1);

    const message = String(mockAlertSvc.showError.mock.calls[0]?.[0]);
    expect(message).toContain('5,000');
    expect(message).toContain('Free');
    expect(message).toContain('Grassroots');
    expect(message).toContain('100,000');
    expect(component['fileName']()).toBeNull();
    expect(component['rowCount']()).toBe(0);
  });

  it('admits the same over-5,000-row file on a paid plan (the limit is the tenant plan, not 5,000)', async () => {
    userSignal.set({ tenant_plan: 'grassroots' });
    await createComponent();
    await uploadParsedRows(importRowLimitFor('free') + 1);

    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    expect(component['rowCount']()).toBe(importRowLimitFor('free') + 1);
    expect(component['maxRows']()).toBe(importRowLimitFor('grassroots'));
  });

  it('rejects a paid-plan file over 100,000 rows with the split-the-file message, no upgrade nudge', async () => {
    userSignal.set({ tenant_plan: 'movement' });
    await createComponent();
    await uploadParsedRows(importRowLimitFor('movement') + 1);

    const message = String(mockAlertSvc.showError.mock.calls[0]?.[0]);
    expect(message).toContain('100,000');
    expect(message).not.toContain('raises');
    expect(component['fileName']()).toBeNull();
  });

  it('shows the address-locating note only for address-mapped people/household imports on a plan with lookups', async () => {
    userSignal.set({ tenant_plan: 'grassroots', tenant_campaign_addon: true });
    await createComponent();
    await uploadFile('First Name,Street\nAmira,12 Main St\n');

    expect(component['mapping']()).toContain('street1');
    expect(component['showGeocodePacingNote']()).toBe(true);

    // Without address lookups the note is absent — those imports skip geocoding by design.
    userSignal.set({ tenant_plan: 'grassroots' });
    expect(component['showGeocodePacingNote']()).toBe(false);
    userSignal.set({ tenant_plan: 'movement' });
    expect(component['showGeocodePacingNote']()).toBe(true);

    // No address column mapped → nothing to locate → no note.
    userSignal.set({ tenant_plan: 'grassroots', tenant_campaign_addon: true });
    await uploadSampleFile();
    expect(component['showGeocodePacingNote']()).toBe(false);
  });

  it('switches to preview mode for a large file, keeping at most the head rows', async () => {
    await createComponent();
    await uploadSampleFile(PREVIEW_MODE_SIZE);

    expect(component['previewMode']()).toBe(true);
    expect(component['headers']()).toEqual(['First Name', 'Email']);
    expect(component['rowCount']()).toBe(2);
    expect(component['mapping']()).toEqual(['first_name', 'email']);
  });

  it('re-maps the parsed headers when the record type changes', async () => {
    await createComponent();
    await uploadFile('Name,Phone\nAcme,555-1234\n');
    expect(component['mapping']()).toEqual(['first_name', 'mobile']);

    component['setEntity']('companies');

    expect(component['entity']()).toBe('companies');
    expect(component['mapping']()).toEqual(['name', 'phone']);
    expect(mockRouter.navigate).toHaveBeenCalledWith(
      [],
      expect.objectContaining({ queryParams: { type: 'companies' } }),
    );
  });

  it('computes mapped rows using only the mapped, non-blank fields', async () => {
    await createComponent();
    await uploadSampleFile();

    expect(component['mappedRows']()).toEqual([
      { first_name: 'Amira', email: 'amira@example.com' },
      { first_name: 'Dana', email: 'dana@example.com' },
    ]);
  });

  // C2:ADMIN-3
  it('reads a file that was exported from here without the apostrophe an export puts before a +', async () => {
    await createComponent();
    await uploadFile("First Name,Mobile\nAmira,'+1 416 555 0100\n");

    expect(component['mappedRows']()).toEqual([{ first_name: 'Amira', mobile: '+1 416 555 0100' }]);
  });

  it('flags malformed emails as bad-email rows for the Review step', async () => {
    await createComponent();
    await uploadFile('First Name,Email\nAmira,amira@example.com\nBad,not-an-email\n');

    expect(component['badEmailRows']().map((r) => r.email)).toEqual(['not-an-email']);
    expect(component['validEmailRows']().map((r) => r.email)).toEqual(['amira@example.com']);
  });

  it('blocks Continue to review until a required field is mapped', async () => {
    queryParams = { type: 'companies' };
    await createComponent();
    await uploadFile('Website,Phone\nacme.com,555-1234\n');

    expect(component['mapping']()).toEqual(['website', 'phone']);
    expect(component['missingRequiredFields']()).toEqual(['name']);
    expect(component['canContinueToReview']()).toBe(false);

    component['setMapping'](0, 'name');
    expect(component['canContinueToReview']()).toBe(true);
  });

  it('runs the duplicate pre-check on Review in full-parse mode', async () => {
    await createComponent();
    await uploadSampleFile();

    await component['goToReview']();

    expect(mockPersonsSvc.checkDuplicateEmails).toHaveBeenCalledWith(['amira@example.com', 'dana@example.com']);
  });

  it('skips the duplicate pre-check in preview mode and shows the not-checked notice', async () => {
    await createComponent();
    await uploadSampleFile(PREVIEW_MODE_SIZE);

    await component['goToReview']();

    expect(mockPersonsSvc.checkDuplicateEmails).not.toHaveBeenCalled();
    expect(component['duplicateMatches']()).toEqual([]);

    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('not checked for duplicates ahead of time');
    expect(text).toContain('counted while the import runs');
  });

  it('resets all wizard state and returns to the upload step on "Import another file"', async () => {
    await createComponent();
    await uploadSampleFile();
    component['step'].set('confirm');
    component['tagsText'].set('donor');

    component['startOver']();

    expect(component['step']()).toBe('upload');
    expect(component['rowCount']()).toBe(0);
    expect(component['tagsText']()).toBe('');
  });

  it('uploads the original file then runs a people import with the upload handle and index-keyed mapping', async () => {
    await createComponent();
    await uploadSampleFile();
    component['step'].set('confirm');

    await component['runImport']();

    expect(mockImportsSvc.getUploadUrl).toHaveBeenCalledWith('canvass-signups.csv', 'text/csv');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://blob.example/sas',
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'x-ms-blob-type': 'BlockBlob' }),
      }),
    );
    expect(mockPersonsSvc.import).toHaveBeenCalledWith(
      expect.objectContaining({
        upload_handle: 'handle-1',
        mapping: { '0': 'first_name', '1': 'email' },
        duplicate_decision: 'merge',
      }),
    );
    const payload = mockPersonsSvc.import.mock.calls[0][0];
    expect(payload).not.toHaveProperty('rows');
    expect(payload).not.toHaveProperty('source_csv');
    expect(payload).not.toHaveProperty('client_skip_reasons');
    expect(mockImportsSvc.list).toHaveBeenCalled();
    expect(component['run']()).toEqual({
      status: 'done',
      inserted: 2,
      merged: 0,
      skipped: 0,
      errors: 0,
      tag: 'Imported-20260101-0000',
      importId: 'imp-1',
    });
  });

  it('hands off to the imports page instead of polling when a preview-mode import starts', async () => {
    await createComponent();
    await uploadSampleFile(PREVIEW_MODE_SIZE);
    component['step'].set('confirm');

    await component['runImport']();

    expect(mockPersonsSvc.import).toHaveBeenCalledWith(expect.objectContaining({ upload_handle: 'handle-1' }));
    // No inline wait: the wizard never reads the import back, it points at the history page.
    expect(mockImportsSvc.list).not.toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(expect.stringContaining('imports page'));
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/imports'], { queryParams: {} });
  });

  // F1:ADM-11: the import runs, whatever becomes of the page change.
  it('does not call a large import failed when the imports page cannot be opened', async () => {
    mockRouter.navigate.mockRejectedValue(new Error('Failed to fetch dynamically imported module'));
    await createComponent();
    await uploadSampleFile(PREVIEW_MODE_SIZE);
    component['step'].set('confirm');

    await component['runImport']();
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent;
    expect(text).not.toContain('Try again');
    expect(text).toContain('Imported 2 people');
  });

  it('keeps the inline wait-and-complete flow for a small fully-parsed file', async () => {
    await createComponent();
    await uploadSampleFile();
    component['step'].set('confirm');

    await component['runImport']();

    expect(mockImportsSvc.list).toHaveBeenCalled();
    expect(mockRouter.navigate).not.toHaveBeenCalledWith(['/imports'], { queryParams: {} });
    expect(component['run']()).toEqual(expect.objectContaining({ status: 'done' }));
  });

  // frontend-a-12: leaving the page used to stop only a timer that was already set.
  describe('after the page is left', () => {
    /** A promise the test settles by hand. */
    function deferred<T>() {
      let resolve: (value: T) => void = () => undefined;
      let reject: (reason: Error) => void = () => undefined;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    afterEach(() => vi.useRealTimers());

    it.each(['resolves', 'rejects'])('asks for no more progress when the pending request %s', async (outcome) => {
      const pending = deferred<unknown[]>();
      mockImportsSvc.list.mockReturnValue(pending.promise);
      await createComponent();
      await uploadSampleFile();
      vi.useFakeTimers();
      const running = component['runImport']();
      await vi.advanceTimersByTimeAsync(0);
      expect(mockImportsSvc.list).toHaveBeenCalledTimes(1);

      fixture.destroy();
      if (outcome === 'resolves') pending.resolve([{ id: 'imp-1', status: 'processing' }]);
      else pending.reject(new Error('offline'));
      await running;
      await vi.advanceTimersByTimeAsync(10_000);

      expect(mockImportsSvc.list).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['small', undefined],
      ['large', PREVIEW_MODE_SIZE],
    ])('starts the import of a %s file but neither polls nor navigates', async (_size, bytes) => {
      const upload = deferred<{ ok: boolean; status: number }>();
      fetchMock.mockReturnValue(upload.promise);
      await createComponent();
      await uploadSampleFile(bytes);
      const running = component['runImport']();
      await flushAsync();

      fixture.destroy();
      upload.resolve({ ok: true, status: 201 });
      await running;

      expect(mockPersonsSvc.import).toHaveBeenCalledTimes(1);
      expect(mockImportsSvc.list).not.toHaveBeenCalled();
      expect(mockRouter.navigate).not.toHaveBeenCalled();
    });
  });

  it('cuts the preview slice at a record boundary, never inside an open quoted field', async () => {
    await createComponent();
    const HEAD_BYTES = 512 * 1024; // the wizard's PREVIEW_HEAD_BYTES
    const header = 'name,notes\n';
    const filler = 'p,ok\n';
    const fillerCount = Math.floor((HEAD_BYTES - 20 - header.length) / filler.length);
    // The quoted field opens just before the 512 KiB boundary and closes after it, with a
    // line break inside the quotes on the near side of the boundary. A quote-blind cut at
    // the last newline would slice the record mid-field into garbage.
    const straddler = 'Bad,"first line\nsecond line of a quoted note that runs far past the preview boundary"\n';
    const text = header + filler.repeat(fillerCount) + straddler + 'after,row\n';
    const file = makeCsvFile(text);

    const preview: string = await (component as any).readPreviewText(file);

    expect(preview.endsWith('p,ok')).toBe(true); // last complete record survives
    expect(preview).not.toContain('Bad'); // the straddling record is dropped whole
    expect((preview.match(/"/g) ?? []).length % 2).toBe(0); // no quote left open
  });

  it('emits only mapped columns in the mapping payload', async () => {
    await createComponent();
    await uploadFile('First Name,Mystery,Email\nAmira,x,amira@example.com\n');
    component['setMapping'](1, ''); // ensure the unrecognized column stays unmapped

    await component['runImport']();

    expect(mockPersonsSvc.import).toHaveBeenCalledWith(
      expect.objectContaining({ mapping: { '0': 'first_name', '2': 'email' } }),
    );
  });

  it('surfaces an upload failure as an error and never calls the import mutation', async () => {
    await createComponent();
    await uploadSampleFile();
    fetchMock.mockResolvedValue({ ok: false, status: 403 });

    await component['runImport']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(expect.stringContaining('error 403'));
    expect(mockPersonsSvc.import).not.toHaveBeenCalled();
    expect(component['run']()).toEqual(
      expect.objectContaining({ status: 'error', message: expect.stringContaining('error 403') }),
    );
  });

  it('runs a companies import with the upload handle and mapping', async () => {
    queryParams = { type: 'companies' };
    await createComponent();
    await uploadFile('Company Name,Website\nAcme,acme.com\n,orphan.com\n');

    await component['runImport']();

    expect(mockCompaniesSvc.import).toHaveBeenCalledWith(
      expect.objectContaining({
        upload_handle: 'handle-1',
        mapping: { '0': 'name', '1': 'website' },
        file_name: 'canvass-signups.csv',
      }),
    );
    expect(mockCompaniesSvc.import.mock.calls[0][0]).not.toHaveProperty('rows');
    expect(component['run']()).toEqual(expect.objectContaining({ status: 'done' }));
  });

  it('runs a households import with the batch tags', async () => {
    queryParams = { type: 'households' };
    await createComponent();
    await uploadFile('Address,City\n12 Oak St,Springfield\n');
    component['tagsText'].set('yard-sign, canvass');

    await component['runImport']();

    expect(mockHouseholdsSvc.import).toHaveBeenCalledWith(
      expect.objectContaining({
        upload_handle: 'handle-1',
        mapping: { '0': 'street1', '1': 'city' },
        tags: ['yard-sign', 'canvass'],
      }),
    );
  });

  it('runs a tasks import through the tasks service', async () => {
    queryParams = { type: 'tasks' };
    await createComponent();
    await uploadFile('Task,Priority\nCall printers,high\n');

    await component['runImport']();

    expect(mockTasksSvc.import).toHaveBeenCalledWith(
      expect.objectContaining({
        upload_handle: 'handle-1',
        mapping: { '0': 'name', '1': 'priority' },
      }),
    );
  });

  // P2:FE-7: the People page stays in memory and does not know about the import.
  it.each(['completed', 'failed'])('reloads the People page after an import that %s', async (status) => {
    mockPersonsSvc.triggerRefresh = vi.fn();
    mockHouseholdsSvc.triggerRefresh = vi.fn();
    mockCompaniesSvc.triggerRefresh = vi.fn();
    mockImportsSvc.list.mockResolvedValue([{ id: 'imp-1', status, source: 'persons' }]);
    await createComponent();
    await uploadSampleFile();
    await component['runImport']();

    expect(mockPersonsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
  });

  it('reports an error state when the import mutation rejects', async () => {
    await createComponent();
    await uploadSampleFile();
    mockPersonsSvc.import.mockRejectedValue(new Error('Server exploded'));

    await component['runImport']();

    expect(component['run']()).toEqual({ status: 'error', message: 'Server exploded' });
  });

  it('keeps the way back to the go-live wizard when the import started there', async () => {
    await createComponent();
    mockRouter.url = '/imports/new?setup=1&type=people';

    component['setEntity']('companies');
    expect(mockRouter.navigate).toHaveBeenLastCalledWith(
      [],
      expect.objectContaining({ queryParams: { setup: '1', type: 'companies' } }),
    );

    component['viewImported']();
    expect(mockRouter.navigate).toHaveBeenLastCalledWith(['/companies'], { queryParams: { setup: '1' } });

    component['backToHistory']();
    expect(mockRouter.navigate).toHaveBeenLastCalledWith(['/imports'], { queryParams: { setup: '1' } });
  });

  it('shows only the imported people, by the tag their import gave them', async () => {
    await createComponent();
    component['run'].set({
      status: 'done',
      inserted: 2,
      merged: 0,
      skipped: 0,
      errors: 0,
      tag: 'Imported-20261225-0900',
      importId: '5',
    });

    component['viewImported']();

    expect(mockRouter.navigate).toHaveBeenLastCalledWith(['/people'], {
      queryParams: { tag: 'Imported-20261225-0900' },
    });
  });

  it('navigates to the imported records and to the import history page from the done actions', async () => {
    await createComponent();
    component['viewImported']();
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/people'], { queryParams: {} });

    component['backToHistory']();
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/imports'], { queryParams: {} });
  });

  // P1:FE-4. The pickers asked for the first 100 or 200 lists, and the others could not be chosen.
  it('suggests the names of every static list of people', async () => {
    mockListsSvc.getAll.mockImplementation(answerWithManyLists);
    await createComponent();
    await component['loadExistingListNames']();
    expect(component['existingListNames']()).toHaveLength(MANY_LISTS);
  });

  describe('clicking through the steps', () => {
    const MATCH = [{ email: 'amira@example.com', person_id: '7', name: 'Amira', slug: null }];
    const NO_DUPLICATES = 'No duplicate emails and no email problems found in this file.';
    /** Past the two minutes the page waits before it says that the import takes long. */
    const LONGER_THAN_TWO_MINUTES = 125_000;

    afterEach(() => vi.useRealTimers());

    const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const pageText = (): string => (page().textContent ?? '').replace(/\s+/g, ' ');

    async function settle(): Promise<void> {
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
      else await flushAsync();
      fixture.detectChanges();
    }

    function findButton(part: string): HTMLButtonElement | undefined {
      return Array.from(page().querySelectorAll('button')).find((b) => b.textContent?.includes(part));
    }

    async function clickButton(part: string): Promise<void> {
      const button = findButton(part);
      if (!button) throw new Error(`No button "${part}".`);
      button.click();
      await settle();
    }

    /** Clicks the numbered circle itself, which is there whether or not the step can be opened. */
    async function clickCircle(label: string): Promise<void> {
      const circle = Array.from(page().querySelectorAll<HTMLElement>('pc-stepper button')).find((step) =>
        step.textContent?.trim().endsWith(label),
      );
      if (!circle) throw new Error(`No step "${label}".`);
      circle.click();
      await settle();
    }

    async function openMapStep(): Promise<void> {
      await createComponent();
      await uploadSampleFile();
      fixture.detectChanges();
      await clickButton('Continue to column mapping');
    }

    async function startImport(): Promise<void> {
      await openMapStep();
      await clickButton('Continue to review');
      await clickButton('Continue to import');
      vi.useFakeTimers();
      await clickButton('Import 2');
      expect(mockPersonsSvc.import).toHaveBeenCalledTimes(1);
    }

    // F1:ADM-3
    it.each([
      ['Continue to review', () => clickButton('Continue to review')],
      ['the Review circle', () => clickCircle('Review')],
    ])('checks the file for duplicates when Review is opened with %s', async (_way, openReview) => {
      mockPersonsSvc.checkDuplicateEmails.mockResolvedValue(MATCH);
      await openMapStep();
      await openReview();
      expect(pageText()).not.toContain(NO_DUPLICATES);
      expect(pageText()).toContain('1 row matches people you already have');
    });

    // F1:ADM-3
    it('says that there are no duplicates only after the check has answered', async () => {
      let answer: (matches: unknown[]) => void = () => undefined;
      mockPersonsSvc.checkDuplicateEmails.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      await openMapStep();
      await clickCircle('Review');
      expect(pageText()).not.toContain(NO_DUPLICATES);
      expect(findButton('Continue to import')?.disabled ?? true).toBe(true);

      answer([]);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(pageText()).toContain(NO_DUPLICATES);
      });
      expect(findButton('Continue to import')?.disabled).toBe(false);
    });

    // F1:ADM-3
    it('keeps the result of the newest check when an older one answers later', async () => {
      let answerFirst: (matches: unknown[]) => void = () => undefined;
      mockPersonsSvc.checkDuplicateEmails
        .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
        .mockResolvedValueOnce(MATCH);
      await openMapStep();
      await clickCircle('Review');
      await clickCircle('Map columns');
      await clickCircle('Review');
      answerFirst([]);
      await settle();
      expect(component['duplicateMatches']()).toEqual(MATCH);
    });

    // F1:ADM-2
    it('imports a second file that is chosen through the step circles', async () => {
      await openMapStep();
      await clickButton('Continue to review');
      await clickButton('Continue to import');
      await clickButton('Import 2');
      expect(pageText()).toContain('Imported 2 people');

      await clickCircle('Upload');
      await clickButton('Remove');
      await uploadFile('First Name,Email\nZed,zed@example.com\n');
      fixture.detectChanges();
      await clickButton('Continue to column mapping');
      await clickButton('Continue to review');
      await clickButton('Continue to import');
      expect(pageText()).not.toContain('Imported 2 people');
      await clickButton('Import 1');
      expect(mockPersonsSvc.import).toHaveBeenCalledTimes(2);
    });

    // F1:ADM-2
    it('does not show the result of one record type under another', async () => {
      await openMapStep();
      await clickButton('Continue to review');
      await clickButton('Continue to import');
      await clickButton('Import 2');
      component['setEntity']('households');
      expect(component['run']()).toEqual({ status: 'idle' });
    });

    // F1:ADM-11
    it.each([
      ['is still running', () => mockImportsSvc.list.mockResolvedValue([{ id: 'imp-1', status: 'processing' }])],
      ['cannot be asked about', () => mockImportsSvc.list.mockRejectedValue(new Error('offline'))],
    ])('does not offer to run an import again that %s after two minutes', async (_state, answer) => {
      const finished = await mockImportsSvc.list();
      answer();
      await startImport();
      await vi.advanceTimersByTimeAsync(LONGER_THAN_TWO_MINUTES);
      fixture.detectChanges();

      expect(findButton('Try again')).toBeUndefined();
      expect(page().querySelector('[role=alert]')).toBeNull();
      expect(pageText()).toContain('This import has not finished yet');
      expect(findButton('Go to import history')).toBeDefined();
      // No way back to the steps where the same file can be sent once more.
      for (const label of ['Upload', 'Map columns', 'Review']) await clickCircle(label);
      expect(component['step']()).toBe('confirm');
      await component['runImport']();
      expect(mockPersonsSvc.import).toHaveBeenCalledTimes(1);

      // The page still shows how it ends.
      mockImportsSvc.list.mockResolvedValue(finished);
      await vi.advanceTimersByTimeAsync(10_000);
      fixture.detectChanges();
      expect(pageText()).toContain('Imported 2 people');
    });

    // F1:ADM-11
    it('does not let the file be chosen again while its import runs', async () => {
      mockImportsSvc.list.mockResolvedValue([{ id: 'imp-1', status: 'processing' }]);
      await startImport();
      await clickCircle('Upload');
      expect(component['step']()).toBe('confirm');
      expect(pageText()).toContain('Importing 2 rows');
    });

    it('says that the file is being uploaded, and only then that the page can be left', async () => {
      let answer: (value: unknown) => void = () => undefined;
      mockImportsSvc.getUploadUrl.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      await openMapStep();
      await clickButton('Continue to review');
      await clickButton('Continue to import');
      await clickButton('Import 2');
      expect(pageText()).toContain('Uploading');
      expect(pageText()).not.toContain('You can leave this page');

      mockImportsSvc.list.mockResolvedValue([{ id: 'imp-1', status: 'processing' }]);
      answer({ uploadUrl: 'https://storage.example/put', uploadHandle: 'handle' });
      await settle();
      expect(pageText()).toContain('You can leave this page');
    });

    it('says how many rows are done, once the server has counted them', async () => {
      const running = { id: 'imp-1', status: 'processing', insertedCount: 0, skippedCount: 0, errorCount: 0 };
      mockImportsSvc.list.mockResolvedValue([{ ...running, rowCount: 0 }]);
      await startImport();
      expect(pageText()).toContain('Counting rows');

      mockImportsSvc.list.mockResolvedValue([{ ...running, rowCount: 2, insertedCount: 1 }]);
      await vi.advanceTimersByTimeAsync(5000);
      fixture.detectChanges();
      expect(pageText()).toContain('1 of 2 rows');
    });

    // F1:ADM-11: when the answer to the start is lost, the import can be running.
    it('does not offer to import the file again when nobody knows whether the import started', async () => {
      const failure = TRPCClientError.from(new Error('Failed to fetch'));
      mockPersonsSvc.import.mockRejectedValue(new NoReplyError('We couldn’t confirm that this went through.', failure));
      await startImport();
      expect(findButton('Try again')).toBeUndefined();
      expect(pageText()).toContain('This import may have started');
      expect(findButton('Go to import history')).toBeDefined();
      await clickCircle('Upload');
      expect(component['step']()).toBe('confirm');
      await component['runImport']();
      expect(mockPersonsSvc.import).toHaveBeenCalledTimes(1);
    });

    it('control: the file can be sent again when the connection was lost before the import was asked for', async () => {
      const failure = TRPCClientError.from(new Error('Failed to fetch'));
      mockImportsSvc.getUploadUrl.mockRejectedValueOnce(new NoReplyError('We can’t reach pplCRM.', failure));
      await openMapStep();
      await clickButton('Continue to review');
      await clickButton('Continue to import');
      await clickButton('Import 2');
      expect(mockPersonsSvc.import).not.toHaveBeenCalled();
      await clickButton('Try again');
      expect(mockPersonsSvc.import).toHaveBeenCalledTimes(1);
    });

    it('stops asking about a long import when the page is left', async () => {
      mockImportsSvc.list.mockResolvedValue([{ id: 'imp-1', status: 'processing' }]);
      await startImport();
      await vi.advanceTimersByTimeAsync(LONGER_THAN_TWO_MINUTES);
      fixture.destroy();
      // ImportWatchService goes on until the import ends, once every 15 seconds. The page asked every 5.
      const asked = mockImportsSvc.list.mock.calls.length;
      await vi.advanceTimersByTimeAsync(LONGER_THAN_TWO_MINUTES);
      expect(mockImportsSvc.list.mock.calls.length - asked).toBeLessThanOrEqual(LONGER_THAN_TWO_MINUTES / 15_000);
    });

    // It asks for as long as the import runs, so without a connection a message would come every few seconds.
    it('asks about the import without a message for each request that fails', async () => {
      mockImportsSvc.list.mockRejectedValue(new Error('offline'));
      await startImport();
      await vi.advanceTimersByTimeAsync(LONGER_THAN_TWO_MINUTES);
      const loud = mockImportsSvc.list.mock.calls.filter(([options]: { silent?: boolean }[]) => !options?.silent);
      expect(loud).toEqual([]);
    });

    it('control: an import that really failed can be tried again', async () => {
      mockImportsSvc.list.mockResolvedValue([{ id: 'imp-1', status: 'failed', errorMessage: 'Too many rows' }]);
      await startImport();
      expect(pageText()).toContain('Too many rows');
      await clickButton('Try again');
      expect(mockPersonsSvc.import).toHaveBeenCalledTimes(2);
    });
  });
});
