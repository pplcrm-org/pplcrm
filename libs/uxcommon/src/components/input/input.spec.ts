import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { form } from '@angular/forms/signals';
import { By } from '@angular/platform-browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { Input } from './input';

describe('Input Component', () => {
  let fixture: ComponentFixture<Input>;
  let testForm: any;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Input],
    }).compileComponents();

    TestBed.runInInjectionContext(() => {
      const payload = signal({ testField: '' });
      testForm = form(payload, () => {
        /* noop */
      });
    });

    fixture = TestBed.createComponent(Input);
    fixture.componentRef.setInput('formField', testForm.testField);
    fixture.detectChanges();
  });

  describe('a date field', () => {
    const control = (): HTMLInputElement => fixture.debugElement.query(By.css('input')).nativeElement;
    const isChanged = (): boolean => testForm.testField().dirty();

    /** What the browser sends when the control appears, and when its value becomes readable or unreadable. */
    const validityAnimation = (name: 'ng-valid' | 'ng-invalid', badInput: boolean): void => {
      Object.defineProperty(control(), 'validity', { value: { badInput }, configurable: true });
      const event = new Event('animationstart', { bubbles: true });
      Object.defineProperty(event, 'animationName', { value: name });
      control().dispatchEvent(event);
      fixture.detectChanges();
    };

    beforeEach(() => {
      fixture.destroy();
      fixture = TestBed.createComponent(Input);
      fixture.componentRef.setInput('type', 'date');
      fixture.componentRef.setInput('formField', testForm.testField);
      fixture.detectChanges();
      document.body.appendChild(fixture.nativeElement);
    });

    it('is not changed by appearing on the page', () => {
      validityAnimation('ng-valid', false);
      expect(isChanged()).toBe(false);
    });

    it('reports a half-typed date, and accepts the field again when it is cleared', () => {
      control().focus();
      validityAnimation('ng-invalid', true);
      expect(testForm.testField().invalid()).toBe(true);
      expect(isChanged()).toBe(true);
      validityAnimation('ng-valid', false);
      expect(testForm.testField().invalid()).toBe(false);
    });
  });
});
