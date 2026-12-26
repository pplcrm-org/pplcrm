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
});
