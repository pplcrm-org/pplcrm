import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TitleTooltips } from './title-tooltips';

/** jsdom has neither popovers nor PointerEvent.pointerType, so both are given here. */
function pointer(type: string, target: Element, relatedTarget: Element | null = null): void {
  const event = new MouseEvent(type, { bubbles: true, relatedTarget });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  target.dispatchEvent(event);
}

describe('TitleTooltips', () => {
  let stop: () => void;
  let button: HTMLButtonElement;
  const shown = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    shown.mockReset();
    HTMLElement.prototype.showPopover = function (this: HTMLElement): void {
      shown(this.textContent);
    };
    HTMLElement.prototype.hidePopover = vi.fn();
    button = document.createElement('button');
    button.title = 'Undo';
    document.body.appendChild(button);
    stop = TestBed.inject(TitleTooltips).start();
  });

  afterEach(() => {
    stop();
    button.remove();
    vi.useRealTimers();
  });

  it('shows the title after a short wait and keeps the name of the icon button', () => {
    pointer('pointerover', button);
    expect(shown).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(shown).toHaveBeenCalledWith('Undo');
    expect(button.hasAttribute('title')).toBe(false);
    expect(button.getAttribute('aria-label')).toBe('Undo');
  });

  it('gives the title back when the pointer leaves', () => {
    pointer('pointerover', button);
    pointer('pointerout', button);
    vi.advanceTimersByTime(400);
    expect(shown).not.toHaveBeenCalled();
    expect(button.title).toBe('Undo');
  });

  it('keeps a title that the page wrote while the tooltip was open', () => {
    pointer('pointerover', button);
    vi.advanceTimersByTime(400);
    button.title = 'Nothing to undo';
    pointer('pointerout', button);
    expect(button.title).toBe('Nothing to undo');
  });

  it('does not repeat the words on the button', () => {
    button.textContent = 'Undo';
    pointer('pointerover', button);
    vi.advanceTimersByTime(400);
    expect(shown).not.toHaveBeenCalled();
  });
});
