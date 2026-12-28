import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { Disclosure } from './disclosure';

@Component({
  imports: [Disclosure],
  template: `<pc-disclosure label="More details" [(open)]="open"><input /></pc-disclosure>`,
})
class Host {
  public readonly open = signal(false);
}

describe('Disclosure', () => {
  let fixture: ComponentFixture<Host>;
  const details = (): HTMLDetailsElement => fixture.nativeElement.querySelector('details');

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
  });

  it('starts closed, with its label on the line that opens it', () => {
    expect(details().open).toBe(false);
    expect(details().querySelector('summary')?.textContent?.trim()).toBe('More details');
    expect(details().querySelector('summary input')).toBeNull();
  });

  it('opens when the page says so', () => {
    fixture.componentInstance.open.set(true);
    fixture.detectChanges();
    expect(details().open).toBe(true);
  });

  it('tells the page when the user opens it', () => {
    details().open = true;
    details().dispatchEvent(new Event('toggle'));
    expect(fixture.componentInstance.open()).toBe(true);
  });
});
