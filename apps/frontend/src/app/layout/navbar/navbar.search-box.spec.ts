import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { SidebarService } from 'apps/frontend/src/app/layout/sidebar/sidebar-service';
import { ThemeService } from 'apps/frontend/src/app/layout/theme/theme-service';
import { beforeEach, describe, expect, it } from 'vitest';
import { EmailActionsStore } from '../../experiences/emails/services/store/email-actions.store';
import { NotificationsService } from '../../services/api/notifications-service';
import { SearchService } from '../../services/api/search-service';
import { FullScreenService } from '../../services/fullscreen.service';
import { Navbar } from './navbar';

/** The search box with the real search service, which the list on the page also uses. (F4:SHR-9) */
describe('Navbar search box', () => {
  let fixture: ComponentFixture<Navbar>;
  let search: SearchService;
  let input: HTMLInputElement;

  beforeEach(() => {
    const user = signal({ name: 'T', role: 'admin', tenant_org_mode: 'church' });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: FullScreenService, useValue: { isFullScreenMode: () => false } },
        { provide: SidebarService, useValue: { isMobileOpen: () => false, findItemForUrl: () => undefined } },
        { provide: ThemeService, useValue: { getTheme: () => 'light' } },
        {
          provide: NotificationsService,
          useValue: { getLatest: () => Promise.resolve([]), getUnreadCount: () => Promise.resolve(0) },
        },
        { provide: EmailActionsStore, useValue: { sendingCount: () => 0 } },
        { provide: SettingsService, useValue: { snapshotSignal: signal({}) } },
      ],
    });
    search = TestBed.inject(SearchService);
    search.registerGridConsumer(document.body);
    fixture = TestBed.createComponent(Navbar);
    fixture.componentInstance['showSearchBar']();
    fixture.detectChanges();
    const found = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type="text"]');
    if (!found) throw new Error('The search box was not rendered');
    input = found;
  });

  function type(text: string): void {
    input.value = text;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('is emptied when the search is cleared from the list', () => {
    type('smith');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect(search.getFilterText()).toBe('smith');

    search.clearSearch(); // the "search" filter chip or "Clear all" above the list
    fixture.detectChanges();
    expect(input.value).toBe('');

    type('jones');
    expect(input.value).toBe('jones');
  });

  it('keeps capitals and spaces while the user types, though the list searches without them', () => {
    type('Ann  ');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect(input.value).toBe('Ann  ');
    expect(search.getFilterText()).toBe('ann');
  });

  it('shows a search that was started from the command palette', () => {
    search.doSearchImmediate('Smith');
    fixture.detectChanges();
    expect(input.value).toBe('Smith');
  });
});
