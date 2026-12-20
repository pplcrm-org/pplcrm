import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EmailPrinter } from '../../services/email-printer';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailList } from './email-list';

const email = (id: string, subject: string) => ({
  id,
  subject,
  from_email: `${id}@example.org`,
  updated_at: new Date('2026-01-01T00:00:00Z'),
  is_read: true,
});

describe('EmailList rows', () => {
  const selectedId = signal<string | null>('a');

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        { provide: EmailPrinter, useValue: {} },
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: signal([email('a', 'First'), email('b', 'Second')]),
            currentSelectedFolderId: signal(null),
            currentSelectedEmailId: selectedId,
            isLoadingMore: signal(false),
            emailsFetching: signal(false),
            selectEmail: vi.fn(),
          },
        },
      ],
    });
  });

  it('opens an email from a focusable button and marks the open one', () => {
    const fixture = TestBed.createComponent(EmailList);
    const opened: string[] = [];
    fixture.componentInstance.emailSelected.subscribe((e) => opened.push(e.id));
    fixture.detectChanges();

    const rows = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('@example.org'),
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.getAttribute('aria-current'))).toEqual(['true', null]);

    const second = rows.find((r) => r.textContent?.includes('Second'));
    expect(second?.tabIndex).toBe(0);
    second?.click();

    expect(opened).toEqual(['b']);
  });
});

describe('EmailList selection', () => {
  function setup(loaded: ReturnType<typeof email>[], selected: string | null) {
    const emails = signal(loaded);
    const folder = signal<string | null>('11');
    const selectedId = signal(selected);
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        { provide: EmailPrinter, useValue: {} },
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: emails,
            currentSelectedFolderId: folder,
            currentSelectedEmailId: selectedId,
            isLoadingMore: signal(false),
            emailsFetching: signal(false),
            selectEmail: (e: { id: string } | null) => selectedId.set(e?.id ?? null),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(EmailList);
    fixture.detectChanges();
    return { emails, selectedId, fixture };
  }
  const [a, b] = [email('a', 'First'), email('b', 'Second')];

  it('keeps an email opened from a link while its folder loads', () => {
    const { emails, selectedId, fixture } = setup([], 'b');
    expect(selectedId()).toBe('b');
    emails.set([a, b]);
    fixture.detectChanges();
    expect(selectedId()).toBe('b');
  });

  it('keeps an email opened from a link when the folder was already loaded, or does not list it yet', () => {
    expect(setup([a, b], 'b').selectedId()).toBe('b');
    TestBed.resetTestingModule();
    expect(setup([a, b], 'older').selectedId()).toBe('older');
  });

  it('opens the first email of a folder, and the next one when the open email is removed', () => {
    const { emails, selectedId, fixture } = setup([a, b], null);
    expect(selectedId()).toBe('a');
    emails.set([b]);
    fixture.detectChanges();
    expect(selectedId()).toBe('b');
    emails.set([]);
    fixture.detectChanges();
    expect(selectedId()).toBeNull();
  });
});
