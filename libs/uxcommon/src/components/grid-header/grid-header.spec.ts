import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { GridHeaderComponent } from './grid-header';

describe('GridHeaderComponent', () => {
  const headings = (embedded: boolean): string[] => {
    const fixture = TestBed.createComponent(GridHeaderComponent);
    fixture.componentRef.setInput('title', 'People');
    fixture.componentRef.setInput('embedded', embedded);
    fixture.detectChanges();
    const found = (fixture.nativeElement as HTMLElement).querySelectorAll('h1, h2');
    return [...found].map((heading) => `${heading.tagName} ${heading.textContent}`);
  };

  it('names the page in the main heading', () => {
    expect(headings(false)).toEqual(['H1 People']);
  });

  it('leaves the main heading to the page around it when embedded', () => {
    expect(headings(true)).toEqual(['H2 People']);
  });

  const aboutText = (inputs: Record<string, unknown>): string | undefined => {
    const fixture = TestBed.createComponent(GridHeaderComponent);
    fixture.componentRef.setInput('title', 'Newsletters');
    fixture.componentRef.setInput('description', 'What this page is for.');
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector('button[aria-label="About this page"]');
    return button?.textContent?.trim();
  };

  it('shows the name of the about button when there is no count beside it', () => {
    expect(aboutText({ totalSentence: null })).toBe('About this page');
  });

  it('shows only the icon beside a count or a sentence', () => {
    expect(aboutText({ totalCount: 0 })).toBe('');
    expect(aboutText({ totalSentence: '2 in progress' })).toBe('');
  });
});
