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

  // KNOWN DEFECT CRM-1 (REVIEW8.md / REVIEW10.md) — the request omits the 'id' column, so every row link becomes /people/undefined.
  // Asserts the correct behaviour; expected to fail until fixed. When this starts failing because the code now passes, change it.fails to it.
  it.fails('requests the id column so each person can be linked', () => {
    const columns: string[] = personsSvc.getByCompanyId.mock.calls[0][1].columns;
    expect(columns).toContain('id');
  });

  // KNOWN DEFECT CRM-1 (REVIEW8.md / REVIEW10.md) — the request omits the 'id' column, so every row link becomes /people/undefined.
  // Asserts the correct behaviour; expected to fail until fixed. When this starts failing because the code now passes, change it.fails to it.
  it.fails('links the person row to /people/<id>', () => {
    const anchor: HTMLAnchorElement = fixture.nativeElement.querySelector('a');
    expect(anchor.getAttribute('href')).toBe('/people/p1');
  });
});
