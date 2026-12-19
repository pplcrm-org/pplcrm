import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
