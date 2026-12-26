import { Component, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ItemMove, createOrderSaver, moveItem } from './item-move';
import { MoveButtons } from './move-buttons';

@Component({
  imports: [MoveButtons],
  template: `
    @for (item of items(); track item; let i = $index) {
      <div>
        <span class="item">{{ item }}</span>
        <pc-move-buttons [index]="i" [count]="items().length" [name]="item" (moved)="move($event)" />
      </div>
    }
  `,
})
class ListHost {
  public readonly items = signal(['Email', 'Phone', 'City']);
  public move(move: ItemMove): void {
    this.items.set(moveItem(this.items(), move) ?? this.items());
  }
}

describe('MoveButtons', () => {
  let fixture: ComponentFixture<ListHost>;
  let page: HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(ListHost);
    page = fixture.nativeElement;
    // Only an element in the document can have the focus.
    document.body.appendChild(page);
    fixture.detectChanges();
  });
  afterEach(() => page.remove());

  const button = (label: string): HTMLButtonElement => {
    const found = page.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!found) throw new Error(`No button "${label}"`);
    return found;
  };
  const order = () => Array.from(page.querySelectorAll('.item')).map((item) => item.textContent);

  async function press(label: string): Promise<void> {
    button(label).focus();
    button(label).click();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  it('cannot move the first item up or the last item down', () => {
    expect(button('Move Email up').disabled).toBe(true);
    expect(button('Move Email down').disabled).toBe(false);
    expect(button('Move City up').disabled).toBe(false);
    expect(button('Move City down').disabled).toBe(true);
  });

  it('moves the item one place and keeps the focus on the button of that item', async () => {
    fixture.componentInstance.items.set(['Email', 'Phone', 'City', 'Notes']);
    fixture.detectChanges();
    await press('Move City up');
    expect(order()).toEqual(['Email', 'City', 'Phone', 'Notes']);
    expect(document.activeElement).toBe(button('Move City up'));

    await press('Move Email down');
    expect(order()).toEqual(['City', 'Email', 'Phone', 'Notes']);
    expect(document.activeElement).toBe(button('Move Email down'));
  });

  it('focuses the other button of the item when it reaches the end of the list', async () => {
    await press('Move Phone up');
    expect(document.activeElement).toBe(button('Move Phone down'));
    await press('Move Email down');
    expect(document.activeElement).toBe(button('Move Email up'));
  });

  it('shows no buttons for a single item', () => {
    fixture.componentInstance.items.set(['Email']);
    fixture.detectChanges();
    expect(page.querySelector('button')).toBeNull();
  });
});

describe('createOrderSaver', () => {
  const up = (previousIndex: number): ItemMove => ({ previousIndex, currentIndex: previousIndex - 1 });

  it('saves one order at a time, in the order of the moves', async () => {
    const items = signal(['a', 'b', 'c']);
    const answers: (() => void)[] = [];
    const save = vi.fn((_items: string[]) => new Promise<void>((resolve) => answers.push(resolve)));
    const reorder = createOrderSaver(items);

    const first = reorder(up(2), save);
    const second = reorder(up(1), save);
    expect(items()).toEqual(['c', 'a', 'b']);
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    answers[0]?.();
    await first;
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    answers[1]?.();
    await second;
    expect(save.mock.calls.map(([order]) => order.join(''))).toEqual(['acb', 'cab']);
  });

  it('goes back to the last stored order when every save fails', async () => {
    const items = signal(['a', 'b', 'c']);
    const reorder = createOrderSaver(items);
    const save = () => Promise.reject(new Error('offline'));
    const results = await Promise.allSettled([reorder(up(2), save), reorder(up(1), save)]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(items()).toEqual(['a', 'b', 'c']);
  });

  it('leaves a list alone that was replaced before the save failed', async () => {
    const items = signal(['a', 'b']);
    const moving = createOrderSaver(items)(up(1), () => Promise.reject(new Error('offline')));
    items.set(['x', 'y']);
    await expect(moving).rejects.toThrow('offline');
    expect(items()).toEqual(['x', 'y']);
  });

  it('saves nothing for a move that changes nothing', async () => {
    const save = vi.fn();
    const reorder = createOrderSaver(signal(['a', 'b']));
    await expect(reorder({ previousIndex: 1, currentIndex: 1 }, save)).resolves.toBe(false);
    await expect(reorder(up(0), save)).resolves.toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});
