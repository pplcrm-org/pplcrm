import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TeamsGridComponent } from './teams-grid';
import { TeamsService } from '../services/teams-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

class MockTeamsService {
  getAll = vi.fn().mockResolvedValue({ rows: [], count: 0 });
  abort = vi.fn();
  refreshCount = signal(0);
}

class MockAlertService {
  showError = vi.fn();
  showSuccess = vi.fn();
}

describe('TeamsGridComponent', () => {
  let component: TeamsGridComponent;
  let fixture: ComponentFixture<TeamsGridComponent>;
  let teamsSvc: MockTeamsService;

  beforeEach(async () => {
    teamsSvc = new MockTeamsService();
    await TestBed.configureTestingModule({
      imports: [TeamsGridComponent],
      providers: [
        provideRouter([]),
        { provide: TeamsService, useValue: teamsSvc },
        { provide: AlertService, useValue: new MockAlertService() },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TeamsGridComponent);
    component = fixture.componentInstance;
  });

  it('should map getAll rows into typed team cards on init', async () => {
    teamsSvc.getAll.mockResolvedValueOnce({
      rows: [
        {
          id: 7,
          name: 'Door knockers',
          description: 'Ward 3',
          team_lead_user_name: 'Jane Smith',
          team_captain_name: 'Omar Diaz',
          volunteer_count: 12,
        },
      ],
      count: 1,
    });

    fixture.detectChanges();
    await fixture.whenStable();

    const cards = component['teams']();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: '7',
      name: 'Door knockers',
      description: 'Ward 3',
      leadName: 'Jane Smith',
      captainName: 'Omar Diaz',
      volunteerCount: 12,
    });
  });

  const page = async (rows: Record<string, unknown>[]): Promise<string> => {
    teamsSvc.getAll.mockResolvedValueOnce({ rows, count: rows.length });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return String((fixture.nativeElement as HTMLElement).textContent).replace(/\s+/g, ' ');
  };

  it('does not warn about a team that has a lead and no captain', async () => {
    const text = await page([{ id: 1, name: 'Phone bank', team_lead_user_name: 'Jane Smith', team_captain_name: '' }]);
    expect(text).toMatch(/Lead ?Jane Smith/);
    expect(text).not.toContain('No lead');
    expect(text).not.toContain('Captain');
  });

  it('warns about a team without a lead, and names its captain as captain', async () => {
    const text = await page([{ id: 1, name: 'Phone bank', team_lead_user_name: null, team_captain_name: 'Omar Diaz' }]);
    expect(text).toContain('No lead');
    expect(text).toContain('Captain: Omar Diaz');
  });

  it('should compute initials from a lead name', () => {
    expect(component['initialsOf']('Jane Smith')).toBe('JS');
    expect(component['initialsOf']('Cher')).toBe('C');
    expect(component['initialsOf']('')).toBe('?');
  });

  it('says that the teams could not be loaded, not that there are none, and tries again', async () => {
    teamsSvc.getAll.mockRejectedValueOnce(new Error('boom'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('We couldn’t load your teams.');
    expect(element.textContent).not.toContain('No teams yet');

    element.querySelector<HTMLButtonElement>('pc-load-failed button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.textContent).toContain('No teams yet');
  });
});
