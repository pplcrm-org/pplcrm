import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, RouteReuseStrategy, RouterOutlet, provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';

import { CustomRouteReuseStrategy } from './route-reuse-strategy';

@Component({ imports: [RouterOutlet], template: '<div id="page" data-keep-scroll><router-outlet /></div>' })
class Shell {}

@Component({ template: '<div id="column" data-keep-scroll></div>' })
class ListPage {}

@Component({ template: 'record' })
class RecordPage {}

const kept = (key: string) => ({ shouldReuse: true, key });

// UX-09. The browser forgets the scroll position of a page that is taken off the screen.
describe('the scroll position of a page kept in memory', () => {
  let host: HTMLElement;
  let go: (url: string) => Promise<void>;
  const element = (id: string): HTMLElement => {
    const found = host.querySelector<HTMLElement>(`#${id}`);
    if (!found) throw new Error(`no #${id}`);
    return found;
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: RouteReuseStrategy, useClass: CustomRouteReuseStrategy },
        provideRouter([
          { path: 'tasks', component: ListPage, data: kept('tasks') },
          { path: 'tags', component: ListPage, data: kept('tags') },
          { path: 'record', component: RecordPage },
        ]),
      ],
    });
    const fixture = TestBed.createComponent(Shell);
    host = fixture.nativeElement as HTMLElement;
    document.body.append(host);
    go = async (url) => {
      await TestBed.inject(Router).navigateByUrl(url);
      await fixture.whenStable();
    };
    await go('/tasks');
  });

  it('returns with the page, for the page itself and for a part of it', async () => {
    element('page').scrollTop = 400;
    element('column').scrollTop = 90;
    element('column').scrollLeft = 30;

    await go('/record');
    element('page').scrollTop = 0;
    await go('/tasks');

    expect(element('page').scrollTop).toBe(400);
    expect([element('column').scrollTop, element('column').scrollLeft]).toEqual([90, 30]);
  });

  it('is kept for each page on its own', async () => {
    element('page').scrollTop = 400;
    await go('/tags');
    element('page').scrollTop = 25;
    await go('/tasks');
    expect(element('page').scrollTop).toBe(400);
    await go('/tags');
    expect(element('page').scrollTop).toBe(25);
  });
});
