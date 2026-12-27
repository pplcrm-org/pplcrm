import type { WritableSignal } from '@angular/core';
import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import type { SchemaPathTree } from '@angular/forms/signals';
import { disabled, form, validate } from '@angular/forms/signals';
import { By } from '@angular/platform-browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { Toggle } from './toggle';

interface Payload {
  testField: boolean;
}

describe('Toggle Component', () => {
  let fixture: ComponentFixture<Toggle>;
  let payload: WritableSignal<Payload>;
  let testForm: any;

  /** Build the component around a signal form, optionally adding rules to the field. */
  function setup(rules?: (path: SchemaPathTree<Payload>) => void, initial = false): void {
    payload = signal<Payload>({ testField: initial });
    TestBed.runInInjectionContext(() => {
      testForm = form(payload, (p) => {
        rules?.(p);
      });
    });
    fixture = TestBed.createComponent(Toggle);
    fixture.componentRef.setInput('formField', testForm.testField);
    fixture.detectChanges();
  }

  const checkbox = (): HTMLInputElement =>
    fixture.debugElement.query(By.css('input[type="checkbox"]')).nativeElement as HTMLInputElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [Toggle] }).compileComponents();
  });

  it('clicking the checkbox flips the bound value on and back off', () => {
    setup();
    expect(payload().testField).toBe(false);

    checkbox().click();
    fixture.detectChanges();
    expect(payload().testField).toBe(true);
    expect(checkbox().checked).toBe(true);

    checkbox().click();
    fixture.detectChanges();
    expect(payload().testField).toBe(false);
    expect(checkbox().checked).toBe(false);
  });

  it('clicking the label text flips the value (the label is part of the click target)', () => {
    setup();
    fixture.componentRef.setInput('label', 'Send reminders');
    fixture.detectChanges();

    fixture.debugElement.query(By.css('label > span > span')).nativeElement.click();
    fixture.detectChanges();

    expect(payload().testField).toBe(true);
  });

  it('shows a value that is already on as checked', () => {
    setup(undefined, true);
    expect(checkbox().checked).toBe(true);
  });

  it('reflects a change made to the model from outside', () => {
    setup();
    payload.set({ testField: true });
    fixture.detectChanges();
    expect(checkbox().checked).toBe(true);
  });

  it('a disabled field cannot be toggled and keeps its value', () => {
    setup((p) => {
      disabled(p.testField);
    });
    expect(checkbox().disabled).toBe(true);

    checkbox().click();
    fixture.detectChanges();

    expect(payload().testField).toBe(false);
    expect(checkbox().checked).toBe(false);
  });

  it('renders the label as text, not markup', () => {
    setup();
    fixture.componentRef.setInput('label', '<b>Bold</b> reminders');
    fixture.detectChanges();

    const labelSpan = fixture.debugElement.query(By.css('label > span > span'));
    expect(labelSpan.nativeElement.textContent.trim()).toBe('<b>Bold</b> reminders');
    expect(labelSpan.nativeElement.querySelector('b')).toBeNull();
  });

  it('renders no label text when none is given', () => {
    setup();
    expect(fixture.debugElement.query(By.css('label > span > span'))).toBeNull();
  });

  it('shows a validation message only after the field has been touched', () => {
    setup((p) => {
      validate(p.testField, (ctx) => (ctx.value() ? undefined : { kind: 'must-accept', message: 'You must accept' }));
    });
    expect(fixture.nativeElement.textContent).not.toContain('You must accept');

    checkbox().dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('You must accept');

    checkbox().click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('You must accept');
  });
});
