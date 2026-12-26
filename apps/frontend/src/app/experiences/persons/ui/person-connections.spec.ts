import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConnectionsService } from '../../../services/api/connections-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { PersonConnections } from './person-connections';

type Row = { id: string };

describe('PersonConnections when the person changes', () => {
  let fixture: ComponentFixture<PersonConnections>;
  let answers: Map<string, (rows: Row[]) => void>;
  let counts: (number | null)[];
  let getForPerson: ReturnType<typeof vi.fn>;

  const shown = () => fixture.componentInstance['connections']().map((c: Row) => c.id);
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    fixture.detectChanges();
  };
  const show = (personId: string) => {
    fixture.componentRef.setInput('personId', personId);
    fixture.detectChanges();
  };

  beforeEach(() => {
    answers = new Map();
    counts = [];
    getForPerson = vi.fn((id: string) => new Promise<Row[]>((resolve) => answers.set(id, resolve)));
    TestBed.configureTestingModule({
      imports: [PersonConnections],
      providers: [
        { provide: ConnectionsService, useValue: { getForPerson, remove: vi.fn() } },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
      ],
    });
    TestBed.overrideComponent(PersonConnections, { set: { imports: [], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
    fixture = TestBed.createComponent(PersonConnections);
    fixture.componentInstance.countChange.subscribe((n) => counts.push(n));
    show('p1');
  });

  it('loads the next person’s connections and removes the previous person’s at once', async () => {
    answers.get('p1')?.([{ id: 'c1' }]);
    await flush();
    expect(shown()).toEqual(['c1']);

    show('p2');
    expect(shown()).toEqual([]);
    expect(fixture.nativeElement.textContent).not.toContain('No connections recorded');

    answers.get('p2')?.([{ id: 'c2' }, { id: 'c3' }]);
    await flush();
    expect(getForPerson).toHaveBeenCalledTimes(2);
    expect(shown()).toEqual(['c2', 'c3']);
    expect(counts).toEqual([1, 2]);
  });

  it('ignores a slow answer for the previous person', async () => {
    show('p2');
    answers.get('p2')?.([{ id: 'c2' }]);
    await flush();
    answers.get('p1')?.([{ id: 'c1' }]);
    await flush();

    expect(shown()).toEqual(['c2']);
    expect(counts).toEqual([1]);
  });

  it('says that the connections did not load, gives no number, and loads them again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    getForPerson.mockRejectedValueOnce(new Error('down'));
    show('p3');
    await flush();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelector('pc-section-load-failed')).not.toBeNull();
    expect(page.querySelector('pc-empty-state')).toBeNull();
    expect(counts).toEqual([null]);

    page.querySelector('pc-section-load-failed')?.dispatchEvent(new Event('retry'));
    answers.get('p3')?.([{ id: 'c3' }]);
    await flush();
    expect(shown()).toEqual(['c3']);
    expect(page.querySelector('pc-section-load-failed')).toBeNull();
    expect(counts).toEqual([null, 1]);
  });
});
