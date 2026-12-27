import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { FormField, form, pattern, required } from '@angular/forms/signals';
import { beforeEach, describe, expect, it } from 'vitest';

import { CodeInput } from './code-input';

@Component({
  imports: [CodeInput, FormField],
  template: `<pc-code-input label="Verification code" [formField]="field.code" />`,
})
class Host {
  public readonly data = signal({ code: '' });
  public readonly field = form(this.data, (p) => {
    required(p.code);
    pattern(p.code, /^\d{6}$/);
  });
}

describe('CodeInput', () => {
  let fixture: ComponentFixture<Host>;
  const root = (): HTMLElement => fixture.nativeElement;
  const control = (): HTMLInputElement => {
    const found = root().querySelector('input');
    if (!found) throw new Error('no input');
    return found;
  };
  const type = (text: string): void => {
    control().value = text;
    control().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
  });

  it('is one field with six boxes that a phone can fill in', () => {
    expect(root().querySelectorAll('.otp > span')).toHaveLength(6);
    expect(control().autocomplete).toBe('one-time-code');
    expect(control().inputMode).toBe('numeric');
    expect(root().querySelector('pc-field-label label')?.getAttribute('for')).toBe(control().id);
  });

  it.each([
    ['123456', '123456'],
    ['123 456', '123456'],
    [' 123-456 ', '123456'],
    ['12a', '12'],
    ['1234567', '123456'],
  ])('keeps the digits of "%s"', (typed, kept) => {
    type(typed);
    expect(fixture.componentInstance.data().code).toBe(kept);
    expect(control().value).toBe(kept);
  });

  it('drops a wrong character also when the digits stay the same', () => {
    type('12');
    type('12x');
    expect(control().value).toBe('12');
  });

  it('shows what the form holds, so a refused code can be cleared', () => {
    type('123456');
    fixture.componentInstance.data.set({ code: '' });
    fixture.detectChanges();
    expect(control().value).toBe('');
  });

  it('is marked wrong only after the reader has left it', () => {
    type('123');
    expect(control().getAttribute('aria-invalid')).toBeNull();
    control().dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(control().getAttribute('aria-invalid')).toBe('true');
    expect(root().querySelector('.otp-error')).not.toBeNull();
    type('123456');
    expect(control().getAttribute('aria-invalid')).toBeNull();
  });
});
