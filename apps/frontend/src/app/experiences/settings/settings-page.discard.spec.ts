import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../auth/auth-service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { unsavedChangesGuard } from '../../services/unsaved-changes-guard';
import { UserService } from '../../services/user.service';
import { HouseholdsService } from '../households/services/households-service';
import { SettingsService } from './services/settings-service';
import { SettingsPage } from './settings-page';

describe('SettingsPage: Discard changes on a section switch', () => {
  // F1:ADM-4: the router keeps the same component when only the section changes.
  it('throws the edit away, so the next switch does not ask again', async () => {
    const stored = signal<Record<string, unknown>>({ 'organization.name': 'Acme Corp' });
    const confirm = vi.fn().mockResolvedValue(true);
    const read = vi.fn(async () => stored());
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [{ path: 'workspace/:section', component: SettingsPage, canDeactivate: [unsavedChangesGuard] }],
          withComponentInputBinding(),
        ),
        {
          provide: SettingsService,
          useValue: {
            snapshotSignal: stored,
            load: read,
            refresh: read,
            getValue: (key: string, fallback: unknown) => stored()[key] ?? fallback,
            snapshot: () => stored(),
          },
        },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        {
          provide: AuthService,
          useValue: { getCurrentUser: vi.fn().mockResolvedValue(null), getUserSignal: () => signal(null) },
        },
        { provide: UserService, useValue: {} },
        {
          provide: HouseholdsService,
          useValue: { getLastFingerprintRecomputation: vi.fn().mockResolvedValue(null) },
        },
        { provide: ConfirmDialogService, useValue: { confirm } },
      ],
    });
    TestBed.overrideComponent(SettingsPage, { set: { template: '', imports: [] } });
    const harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl('/workspace/organization', SettingsPage);
    await harness.fixture.whenStable();
    const organization = page['sectionStates'].find((s) => s.config.id === 'organization');
    if (!organization) throw new Error('No organization section.');
    const name = organization.form.organization_name();
    name.value.set('Edit I do not want');
    name.markAsDirty();

    expect(await harness.navigateByUrl('/workspace/communications', SettingsPage)).toBe(page); // control
    expect(confirm).toHaveBeenCalledTimes(1); // control: it asked once
    await harness.navigateByUrl('/workspace/access', SettingsPage);
    expect.soft(confirm).toHaveBeenCalledTimes(1);
    expect(organization.payload()['organization_name']).toBe('Acme Corp');
  });
});
