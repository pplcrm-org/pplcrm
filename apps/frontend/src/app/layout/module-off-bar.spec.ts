import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { AuthService } from '../auth/auth-service';
import { OrgModeService } from '../services/org-mode.service';
import { ModuleOffBar } from './module-off-bar';

@Component({ template: '' })
class EmptyPage {}

describe('ModuleOffBar', () => {
  async function openAs(role: string): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [ModuleOffBar],
      providers: [
        provideRouter([{ path: 'donations', component: EmptyPage }]),
        { provide: AuthService, useValue: { getUserSignal: () => signal({ role }) } },
        { provide: OrgModeService, useValue: { enabledModules: signal(new Set()), terms: signal({}) } },
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/donations');
    const fixture = TestBed.createComponent(ModuleOffBar);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it.each(['owner', 'admin'])('links an %s to the switch', async (role) => {
    const bar = await openAs(role);
    expect(bar.querySelector('a')?.getAttribute('href')).toBe('/workspace/modules');
    expect(bar.textContent).not.toContain('Ask a workspace admin');
  });

  it.each(['user', 'viewer'])('tells a %s to ask an admin', async (role) => {
    const bar = await openAs(role);
    expect(bar.querySelector('a')).toBeNull();
    expect(bar.textContent).toContain('Ask a workspace admin to turn it on.');
  });
});
