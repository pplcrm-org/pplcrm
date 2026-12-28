import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Icon } from './icon';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as IconsIndex from './icons.index';
import { By } from '@angular/platform-browser';

describe('Icon Component', () => {
  let fixture: ComponentFixture<Icon>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.spyOn(IconsIndex, 'loadIconSvg').mockImplementation((name) =>
      Promise.resolve(`<svg viewBox="0 0 24 24"><path d="drawing of ${name}"/></svg>`),
    );

    await TestBed.configureTestingModule({
      imports: [Icon],
    }).compileComponents();

    fixture = TestBed.createComponent(Icon);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows the drawing of its name, and the other one while the pointer is on it', async () => {
    const shown = (): string | null | undefined =>
      (fixture.nativeElement as HTMLElement).querySelector('svg path')?.getAttribute('d');
    fixture.componentRef.setInput('name', 'bell');
    fixture.componentRef.setInput('hover', 'star');
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1);
    fixture.detectChanges();
    expect(shown()).toBe('drawing of bell');

    const wrapper = fixture.debugElement.query(By.css('div'));
    wrapper.triggerEventHandler('mouseenter', null);
    fixture.detectChanges();
    expect(shown()).toBe('drawing of star');

    wrapper.triggerEventHandler('mouseleave', null);
    fixture.componentRef.setInput('name', 'home');
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1);
    fixture.detectChanges();
    expect(shown()).toBe('drawing of home');
  });

  it('has its full size before its drawing arrives, so nothing beside it moves', () => {
    fixture.componentRef.setInput('name', 'bell');
    fixture.componentRef.setInput('size', 4);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('svg')).toBeNull();
    expect(host.querySelector('.w-4.h-4')).not.toBeNull();

    fixture.componentRef.setInput('name', 'none');
    fixture.detectChanges();
    expect(host.querySelector('.w-4')).toBeNull();
  });

  it('is an image with a name when it has a label, and hidden from screen readers when it has none', () => {
    const host: HTMLElement = fixture.nativeElement;
    fixture.componentRef.setInput('name', 'home');
    fixture.detectChanges();
    expect(host.getAttribute('aria-hidden')).toBe('true');
    expect(host.hasAttribute('role')).toBe(false);

    fixture.componentRef.setInput('label', 'Owed a yard sign');
    fixture.detectChanges();
    expect(host.getAttribute('role')).toBe('img');
    expect(host.getAttribute('aria-label')).toBe('Owed a yard sign');
    expect(host.hasAttribute('aria-hidden')).toBe(false);
  });
});
