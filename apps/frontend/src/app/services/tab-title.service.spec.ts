import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { beforeEach, describe, expect, it } from 'vitest';

import { TabTitleService } from './tab-title.service';

describe('TabTitleService', () => {
  let service: TabTitleService;
  let breadcrumbs: BreadcrumbsService;

  beforeEach(() => {
    service = TestBed.inject(TabTitleService);
    breadcrumbs = TestBed.inject(BreadcrumbsService);
  });

  const title = (): string => {
    TestBed.tick();
    return TestBed.inject(Title).getTitle();
  };

  // UX-65: every open person was titled "People".
  it('names the open record before its section, and drops it on the way back to the list', () => {
    service.setScreen('People');
    breadcrumbs.setCrumbs([{ label: 'People', route: '/people' }, { label: 'Amira Hassan' }]);
    expect(title()).toBe('Amira Hassan · People · pplCRM');
    expect(service.pageName()).toBe('Amira Hassan, People');

    breadcrumbs.setCrumbs([{ label: 'People', route: '/people' }]);
    expect(title()).toBe('People · pplCRM');
  });

  it('shows no empty part while the record has no name yet', () => {
    service.setScreen('Households');
    breadcrumbs.setCrumbs([{ label: 'Households', route: '/households' }, { label: '' }]);
    expect(title()).toBe('Households · pplCRM');
  });

  it('keeps the live count beside its screen', () => {
    service.setScreen('Inbox');
    service.setCount('Inbox', 12);
    expect(title()).toBe('Inbox (12) · pplCRM');
    service.setCount('Inbox', null);
    expect(title()).toBe('Inbox · pplCRM');
  });
});
