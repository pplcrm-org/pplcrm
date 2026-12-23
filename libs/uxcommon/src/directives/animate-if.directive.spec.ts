import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AnimateIfDirective } from './animate-if.directive';

@Component({
  standalone: true,
  imports: [AnimateIfDirective],
  template: `
    <div *pcAnimateIf="isVisible; enter: enterClass(); exit: exitClass(); duration: duration()">Test Content</div>
  `,
})
class TestHostComponent {
  public duration = signal(300);
  public enterClass = signal('animate-left');
  public exitClass = signal('animate-exit-right');
  public isVisible = signal(true);
}

describe('AnimateIfDirective', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let component: TestHostComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestHostComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(TestHostComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should render the element when isVisible is true', () => {
    const el = fixture.debugElement.query(By.css('div'));
    expect(el).toBeTruthy();
    expect(el.nativeElement.textContent.trim()).toBe('Test Content');
  });

  it('should remove the element immediately when exit class is "animate-none"', () => {
    component.exitClass.set('animate-none');
    fixture.detectChanges();

    component.isVisible.set(false);
    fixture.detectChanges();

    // The element should be removed immediately without waiting for duration/timeout
    const el = fixture.debugElement.query(By.css('div'));
    expect(el).toBeNull();
  });

  describe('hidden and shown again', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const shown = (): number => fixture.nativeElement.querySelectorAll('div').length;

    function show(visible: boolean): void {
      component.isVisible.set(visible);
      fixture.detectChanges();
    }

    // F4:SHR-2
    it.each([0, 100, 299, 300, 400])('stays on the page when it is shown again after %i ms', async (pause) => {
      show(false);
      await vi.advanceTimersByTimeAsync(pause);
      show(true);
      expect(shown()).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(shown()).toBe(1);
    });

    it('is removed at the end of the exit animation of the last time it was hidden', async () => {
      show(false);
      await vi.advanceTimersByTimeAsync(200);
      show(true);
      show(false);
      await vi.advanceTimersByTimeAsync(299);
      expect(shown()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(shown()).toBe(0);
    });
  });
});
