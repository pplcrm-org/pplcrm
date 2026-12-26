import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { ListsService } from '@experiences/lists/services/lists-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { CanWriteDirective } from '@uxcommon/write-access';
import { describe, expect, it, vi } from 'vitest';

import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { ListView } from './list-view';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

/**
 * F6:OUT-1. Lists stored before rules without a value were refused may hold more people than meant.
 * The rules of a stored list cannot be changed, so its page says what to do instead.
 */
describe('the page of a list that has a rule without a value', () => {
  async function textFor(is_dynamic: boolean, value: string): Promise<string> {
    const rules = [{ kind: 'rule', id: 'r', field: 'city', op: 'contains', value }];
    const list = {
      id: '7',
      name: 'Ottawa',
      object: 'people',
      is_dynamic,
      definition: { advancedFilterModel: { kind: 'group', id: 'g', conjunction: 'AND', rules } },
    };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ListsService,
          useValue: {
            getById: vi.fn().mockResolvedValue(list),
            getMemberCount: vi.fn().mockResolvedValue(3),
            getListStats: vi.fn().mockResolvedValue({ newsletters: [] }),
          },
        },
        { provide: AlertService, useValue: { showError: vi.fn() } },
        { provide: BreadcrumbsService, useValue: { setCrumbs: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        { provide: ActivatedRoute, useValue: { ...NO_ADDRESS_PARAMS } },
        { provide: Router, useValue: { navigate: vi.fn() } },
      ],
    });
    // The grids and tabs need many services and have nothing to do with the notice.
    TestBed.overrideComponent(ListView, { set: { imports: [CanWriteDirective], schemas: [NO_ERRORS_SCHEMA] } });
    const fixture = TestBed.createComponent(ListView);
    fixture.componentRef.setInput('id', '7');
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('pc-stat-card')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('pc-loading-block')).toBeNull();
    });
    return fixture.nativeElement.textContent.replace(/\s+/g, ' ');
  }

  it('warns for a smart list, whose members follow the rules', async () => {
    const text = await textFor(true, '');
    expect(text).toContain('One of the rules of this list has no value');
    expect(text).toContain('Newsletters cannot be sent to it');
  });

  it('says nothing when the rules are complete, or when the members were saved once', async () => {
    expect(await textFor(true, 'Ottawa')).not.toContain('has no value');
    TestBed.resetTestingModule();
    expect(await textFor(false, '')).not.toContain('has no value');
  });

  it('offers "Send newsletter" only for a list whose newsletter would be accepted', async () => {
    expect(await textFor(true, 'Ottawa')).toContain('Send newsletter');
    TestBed.resetTestingModule();
    expect(await textFor(true, '')).not.toContain('Send newsletter');
  });
});
