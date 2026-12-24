import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { CAN_WRITE, CanWriteDirective, ReadOnlyDirective, WriteFieldsDirective } from './write-access';

@Component({
  imports: [CanWriteDirective, ReadOnlyDirective, WriteFieldsDirective],
  template: `
    <button *pcCanWrite>Add note</button>
    <p *pcReadOnly>No notes yet.</p>
    <fieldset pcWriteFields>
      <select></select>
    </fieldset>
  `,
})
class Page {}

describe('write access', () => {
  const canWrite = signal(true);

  beforeEach(() => canWrite.set(true));

  function show(): { button: () => Element | null; note: () => Element | null; select: () => Element | null } {
    const fixture = TestBed.createComponent(Page);
    const find = (selector: string) => () => {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).querySelector(selector);
    };
    return { button: find('button'), note: find('p'), select: find('select:disabled') };
  }

  it('shows the control to a user who may change records, and follows a change of role', () => {
    TestBed.configureTestingModule({ providers: [{ provide: CAN_WRITE, useValue: canWrite }] });
    const page = show();
    expect(page.button()).not.toBeNull();
    expect(page.note()).toBeNull();
    expect(page.select()).toBeNull();

    canWrite.set(false);
    expect(page.button()).toBeNull();
    expect(page.note()).not.toBeNull();
    expect(page.select()).not.toBeNull();

    canWrite.set(true);
    expect(page.button()).not.toBeNull();
    expect(page.note()).toBeNull();
    expect(page.select()).toBeNull();
  });

  it('shows everything in an app that does not provide the value', () => {
    const page = show();
    expect(page.button()).not.toBeNull();
    expect(page.select()).toBeNull();
  });
});
