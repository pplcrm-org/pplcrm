import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CompanionSessionService } from './companion-api';
import { OrganizerPage } from './organizer-page';

describe('OrganizerPage', () => {
  let fixture: ComponentFixture<OrganizerPage> | undefined;
  const getOrganizerPage = vi.fn();

  // Destroying the page stops its poll timer.
  afterEach(() => fixture?.destroy());

  async function open(full: boolean): Promise<string> {
    getOrganizerPage.mockResolvedValue({ state: 'live', code: 'ABCD2345', full, pending: [], approvedCount: 4 });
    return show();
  }

  async function show(): Promise<string> {
    TestBed.configureTestingModule({
      providers: [{ provide: CompanionSessionService, useValue: { getOrganizerPage } }],
    });
    const created = TestBed.createComponent(OrganizerPage);
    fixture = created;
    created.componentRef.setInput('token', 'tok');
    created.detectChanges();
    await created.whenStable();
    created.detectChanges();
    const host: HTMLElement = created.nativeElement;
    return (host.textContent ?? '').replace(/\s+/g, ' ');
  }

  it('invites people to scan while the link has room', async () => {
    const text = await open(false);
    expect(text).toContain('Anyone who scans it appears below.');
    expect(text).not.toContain('reached its limit');
  });

  it('offers to try again when the server could not answer, and calls only a refused link inactive', async () => {
    getOrganizerPage.mockResolvedValue({ state: 'unreachable' });
    const text = await show();
    expect(text).toContain('Try again');
    expect(text).not.toContain("isn't active");

    getOrganizerPage.mockResolvedValue({ state: 'dead' });
    const host: HTMLElement | undefined = fixture?.nativeElement;
    host?.querySelector('button')?.click();
    await fixture?.whenStable();
    fixture?.detectChanges();
    expect(host?.textContent).toContain("This organizer link isn't active");
  });

  it('says when the link has reached its limit, and stops inviting people to scan', async () => {
    const text = await open(true);
    expect(text).toContain("This link has reached its limit, so new people can't join with it.");
    expect(text).not.toContain('Anyone who scans it appears below.');
  });
});
