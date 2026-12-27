import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, vi } from 'vitest';
import { DuplicatePageShellComponent } from './duplicate-page-parts';

describe('DuplicatePageShellComponent', () => {
  let component: DuplicatePageShellComponent;
  let fixture: ComponentFixture<DuplicatePageShellComponent>;

  /** The two buttons that change the page, in the order in which they stand. */
  const pageButtons = (): HTMLButtonElement[] =>
    ['Previous', 'Next'].map((word) => {
      const buttons = Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('button'));
      const found = buttons.find((b) =>
        `${b.textContent} ${b.ariaLabel ?? b.getAttribute('aria-label')}`.includes(word),
      );
      if (!found) throw new Error(`No button "${word}"`);
      return found;
    });

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DuplicatePageShellComponent],
      providers: [provideRouter([])],
    }).compileComponents();

    fixture = TestBed.createComponent(DuplicatePageShellComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('title', 'People');
    fixture.componentRef.setInput('description', 'Review duplicates');
    fixture.componentRef.setInput('entityRoute', 'people');
    fixture.componentRef.setInput('isLoading', false);
    fixture.componentRef.setInput('isEmpty', false);
    fixture.componentRef.setInput('currentPage', 1);
    fixture.componentRef.setInput('totalPages', 1);
  });

  it('does not say that there are no duplicates while it is still looking', () => {
    fixture.componentRef.setInput('isLoading', true);
    fixture.componentRef.setInput('isEmpty', true);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain('No duplicates waiting');
  });

  it('should show the "clean database" empty state and link back to the entity route', () => {
    fixture.componentRef.setInput('isEmpty', true);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('No duplicates waiting');
    const link: HTMLAnchorElement = fixture.nativeElement.querySelector('a.btn-primary');
    expect(link.getAttribute('href')).toBe('/people');
  });

  it('should render projected content and pagination controls when there are multiple pages', () => {
    fixture.componentRef.setInput('currentPage', 2);
    fixture.componentRef.setInput('totalPages', 3);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Page 2 of 3');

    const [prevBtn, nextBtn] = pageButtons();
    expect(prevBtn.disabled).toBe(false);
    expect(nextBtn.disabled).toBe(false);
  });

  it('should emit next and prev when pagination buttons are clicked', () => {
    const nextHandler = vi.fn();
    const prevHandler = vi.fn();
    component.next.subscribe(nextHandler);
    component.prev.subscribe(prevHandler);

    fixture.componentRef.setInput('currentPage', 2);
    fixture.componentRef.setInput('totalPages', 3);
    fixture.detectChanges();

    pageButtons().forEach((button) => button.click());

    expect(prevHandler).toHaveBeenCalledTimes(1);
    expect(nextHandler).toHaveBeenCalledTimes(1);
  });

  it.each([
    [1, [true, false]],
    [3, [false, true]],
  ])('does not go past the first or the last page, on page %i of 3', (page, disabled) => {
    fixture.componentRef.setInput('currentPage', page);
    fixture.componentRef.setInput('totalPages', 3);
    fixture.detectChanges();

    expect(pageButtons().map((button) => button.disabled)).toEqual(disabled);
  });
});
