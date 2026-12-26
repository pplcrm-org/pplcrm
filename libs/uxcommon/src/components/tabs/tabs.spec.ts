import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { TabBar } from './tabs';

describe('TabBar with links', () => {
  // UX-62: no link reported that it was the page on screen.
  it('marks only the link to the open page as the current page', async () => {
    TestBed.configureTestingModule({
      providers: [provideRouter(['people', 'households'].map((path) => ({ path, children: [] })))],
    });
    const fixture = TestBed.createComponent(TabBar);
    fixture.componentRef.setInput('tabs', [
      { id: 'people', label: 'People', route: '/people' },
      { id: 'households', label: 'Households', route: '/households' },
    ]);
    const current = async (url: string): Promise<(string | undefined)[]> => {
      await TestBed.inject(Router).navigateByUrl(url);
      await fixture.whenStable();
      const links: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('[aria-current="page"]'));
      return links.map((link) => link.textContent?.trim());
    };

    expect(await current('/people')).toEqual(['People']);
    expect(await current('/households')).toEqual(['Households']);
  });

  it('keeps the page marked while its address carries filters, but not on a page below it', async () => {
    TestBed.configureTestingModule({
      providers: [provideRouter(['tasks', 'tasks/board'].map((path) => ({ path, children: [] })))],
    });
    const fixture = TestBed.createComponent(TabBar);
    fixture.componentRef.setInput('tabs', [
      { id: 'list', label: 'List', route: '/tasks', exact: true },
      { id: 'board', label: 'Board', route: '/tasks/board', exact: true },
    ]);
    const current = async (url: string): Promise<(string | undefined)[]> => {
      await TestBed.inject(Router).navigateByUrl(url);
      await fixture.whenStable();
      const links: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('[aria-current="page"]'));
      return links.map((link) => link.textContent?.trim());
    };

    expect(await current('/tasks?q=signs')).toEqual(['List']);
    expect(await current('/tasks/board?q=signs')).toEqual(['Board']);
  });
});
