import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { AuthService } from '../../auth/auth-service';
import { PlanNotice } from './plan-notice';

function show(role: string): HTMLElement {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthService, useValue: { getUserSignal: () => signal({ role }) } as Partial<AuthService> },
    ],
  });
  const fixture = TestBed.createComponent(PlanNotice);
  fixture.componentRef.setInput('heading', 'Deliveries are part of the Movement plan.');
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('PlanNotice', () => {
  it.each(['owner', 'admin'])('links an %s to the plans', (role) => {
    const page = show(role);
    expect(page.querySelector('a')?.getAttribute('href')).toBe('/workspace/billing');
    expect(page.textContent).not.toContain('Ask an owner or admin');
  });

  it.each(['editor', 'viewer'])('tells an %s whom to ask, without a link they cannot use', (role) => {
    const page = show(role);
    expect(page.querySelector('a')).toBeNull();
    expect(page.textContent).toContain('Ask an owner or admin of your workspace to change the plan.');
  });
});
