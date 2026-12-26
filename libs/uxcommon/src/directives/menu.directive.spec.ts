import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Menu, MenuTrigger } from './menu.directive';

@Component({
  imports: [Menu, MenuTrigger],
  template: `
    <button type="button" id="trigger" [pcMenuTrigger]="menu">Actions</button>
    <div pcMenu #menu="pcMenu">
      <p>Heading</p>
      <button type="button" id="item" (click)="log.push('item')">Rename</button>
      <button type="button" id="inner-trigger" [pcMenuTrigger]="inner">More</button>
      <ul pcMenu #inner="pcMenu">
        <li><button type="button" id="inner-item" (click)="log.push('inner item')">Call</button></li>
      </ul>
    </div>
  `,
})
class Host {
  public readonly log: string[] = [];
}

describe('pcMenu', () => {
  let log: string[];
  let root: HTMLElement;
  const get = (selector: string): HTMLElement => {
    const el = root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`Nothing matches ${selector}`);
    return el;
  };

  beforeEach(() => {
    const fixture = TestBed.createComponent(Host);
    root = fixture.nativeElement;
    document.body.append(root);
    fixture.detectChanges();
    log = fixture.componentInstance.log;
    // jsdom has no popovers.
    get('div[popover]').hidePopover = () => void log.push('closed');
    get('ul[popover]').hidePopover = vi.fn();
  });

  afterEach(() => root.remove());

  it('ties each button to its own menu', () => {
    expect(get('#trigger').getAttribute('popovertarget')).toBe(get('div[popover]').id);
    expect(get('#inner-trigger').getAttribute('popovertarget')).toBe(get('ul[popover]').id);
    expect(get('div[popover]').id).not.toBe(get('ul[popover]').id);
  });

  it('takes the focus on a click, because Safari does not give it', () => {
    get('#trigger').click();
    expect(document.activeElement).toBe(get('#trigger'));
  });

  it('closes, with the focus back on its button, before the chosen item acts', () => {
    get('#trigger').click();
    get('#trigger').blur();
    get('#item').addEventListener('click', () => expect(document.activeElement).toBe(get('#trigger')));
    get('#item').click();
    expect(log).toEqual(['closed', 'item']);
  });

  it('stays open for a press beside the items and for a button that opens a menu inside it', () => {
    get('p').click();
    get('#inner-trigger').click();
    expect(log).toEqual([]);
    get('#inner-item').click();
    expect(log).toEqual(['closed', 'inner item']);
  });
});
