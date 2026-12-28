import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { SIGNUP_URL } from '../ui/site-nav';
import { HomeStory } from './home-story';

describe('HomeStory', () => {
  it('shows the part of the record that belongs to the chosen role', () => {
    TestBed.configureTestingModule({ imports: [HomeStory], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(HomeStory);
    fixture.componentRef.setInput('signupUrl', SIGNUP_URL);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const panel = (): string => host.querySelector('[aria-live] h3')?.textContent ?? '';
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'));
    const headings = buttons.map((button) => {
      button.click();
      fixture.detectChanges();
      expect(buttons.filter((other) => other.getAttribute('aria-pressed') === 'true')).toEqual([button]);
      return panel();
    });
    expect(buttons).toHaveLength(6);
    expect(headings.every(Boolean)).toBe(true);
    expect(new Set(headings).size).toBe(buttons.length);
  });
});
