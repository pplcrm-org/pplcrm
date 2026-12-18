import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PeopleInCompany } from './people-in-company';
import { PersonsService } from '../../persons/services/persons-service';

const STORED_PERSON: Record<string, string> = {
  id: 'p1',
  first_name: 'Ada',
  last_name: 'Lovelace',
  email: 'ada@example.com',
  phone: '555-0100',
};

describe('PeopleInCompany links', () => {
  let fixture: ComponentFixture<PeopleInCompany>;
  let personsSvc: any;

  beforeEach(async () => {
    // Behaves like the backend repository: only the requested columns come back.
    personsSvc = {
      getByCompanyId: vi.fn().mockImplementation((_id: string, options?: { columns?: string[] }) => {
        const cols = options?.columns ?? Object.keys(STORED_PERSON);
        const row: Record<string, string> = {};
        for (const c of cols) row[c] = STORED_PERSON[c];
        return Promise.resolve([row]);
      }),
    };
    await TestBed.configureTestingModule({
      imports: [PeopleInCompany],
      providers: [provideRouter([]), { provide: PersonsService, useValue: personsSvc }],
    }).compileComponents();
    fixture = TestBed.createComponent(PeopleInCompany);
    fixture.componentRef.setInput('companyId', 'c1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('control: shows the person returned for the company, with name and email', () => {
    expect(personsSvc.getByCompanyId).toHaveBeenCalledTimes(1);
    expect(personsSvc.getByCompanyId.mock.calls[0][0]).toBe('c1');
    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('Ada Lovelace');
    expect(text).toContain('ada@example.com');
    expect(fixture.nativeElement.querySelectorAll('a')).toHaveLength(1);
  });

  // Regression for CRM-1 (REVIEW8.md / REVIEW10.md): the request left out the 'id' column and the
  // server returns only the requested columns, so every row link pointed at no person.
  it('requests the id column so each person can be linked', () => {
    const columns: string[] = personsSvc.getByCompanyId.mock.calls[0][1].columns;
    expect(columns).toContain('id');
  });

  it('links the person row to /people/<id>', () => {
    const anchor: HTMLAnchorElement = fixture.nativeElement.querySelector('a');
    expect(anchor.getAttribute('href')).toBe('/people/p1');
  });

  it('requests every column the row displays, and the same columns on the next page', async () => {
    const first: string[] = personsSvc.getByCompanyId.mock.calls[0][1].columns;
    expect([...first].sort()).toEqual(['email', 'first_name', 'id', 'last_name']);

    // A full first page turns on "Show more"; the second request must ask for the id too.
    const fullPage = Array.from({ length: 25 }, (_, i) => ({
      id: `p${i + 1}`,
      first_name: 'Person',
      last_name: String(i + 1),
      email: null,
    }));
    personsSvc.getByCompanyId.mockReset();
    personsSvc.getByCompanyId
      .mockResolvedValueOnce(fullPage)
      .mockResolvedValueOnce([{ id: 'p26', first_name: 'Grace', last_name: 'Hopper', email: null }]);
    fixture.componentRef.setInput('companyId', 'c2');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const more: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    more.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(personsSvc.getByCompanyId).toHaveBeenCalledTimes(2);
    expect(personsSvc.getByCompanyId.mock.calls[1][0]).toBe('c2');
    expect(personsSvc.getByCompanyId.mock.calls[1][1]).toMatchObject({ offset: 25 });
    expect(personsSvc.getByCompanyId.mock.calls[1][1].columns).toContain('id');
    const hrefs = Array.from(fixture.nativeElement.querySelectorAll('a') as NodeListOf<HTMLAnchorElement>).map((a) =>
      a.getAttribute('href'),
    );
    expect(hrefs).toHaveLength(26);
    expect(hrefs[0]).toBe('/people/p1');
    expect(hrefs[25]).toBe('/people/p26');
  });
});
