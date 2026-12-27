import { ComponentFixture, TestBed } from '@angular/core/testing';
import { LoadMore } from './load-more';

describe('LoadMore', () => {
  let fixture: ComponentFixture<LoadMore>;

  const show = (inputs: Record<string, unknown>): HTMLButtonElement | null => {
    fixture = TestBed.createComponent(LoadMore);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('button');
  };
  const text = (button: HTMLElement | null): string => (button?.textContent ?? '').replace(/\s+/g, ' ').trim();

  it('names how many rows are shown and how many there are', () => {
    expect(text(show({ shown: 50, total: 1234 }))).toBe('Load more (50 of 1,234 shown)');
  });

  it('is not there when every row is shown', () => {
    expect(show({ shown: 12, total: 12 })).toBeNull();
    expect(show({ shown: 0, total: 0 })).toBeNull();
  });

  it('follows hasMore when the total is unknown', () => {
    expect(text(show({ shown: 20, hasMore: true }))).toBe('Load more (20 shown)');
    expect(show({ shown: 20, hasMore: false })).toBeNull();
  });

  it('asks for the next part once, and not while one is being read', () => {
    const button = show({ shown: 20, total: 40 });
    const asked = vi.fn();
    fixture.componentInstance.more.subscribe(asked);
    button?.click();
    expect(asked).toHaveBeenCalledTimes(1);

    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    button?.click();
    expect(asked).toHaveBeenCalledTimes(1);
  });
});
