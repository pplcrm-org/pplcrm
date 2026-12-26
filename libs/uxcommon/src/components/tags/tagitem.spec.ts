import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { TagItem } from './tagitem';

describe('TagItem', () => {
  let component: TagItem;
  let fixture: ComponentFixture<TagItem>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TagItem],
    }).compileComponents();

    fixture = TestBed.createComponent(TagItem);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('name', 'donor');
    fixture.detectChanges();
  });

  it('capitalizes the first letter of the name for display', () => {
    fixture.componentRef.setInput('name', 'donor');
    fixture.detectChanges();
    const label = fixture.debugElement.query(By.css('.tag-label'));
    expect(label.nativeElement.textContent.trim()).toBe('Donor');
  });

  it('emits click with the raw name when the label is clicked', () => {
    const spy = vi.fn();
    component.tagClicked.subscribe(spy);

    fixture.debugElement.query(By.css('.tag-label')).nativeElement.click();

    expect(spy).toHaveBeenCalledWith('donor');
  });

  it('emits close with the raw name when the remove icon is clicked', () => {
    fixture.componentRef.setInput('canDelete', true);
    fixture.detectChanges();
    const spy = vi.fn();
    component.tagClosed.subscribe(spy);

    fixture.debugElement.query(By.css('.tag-remove')).nativeElement.click();

    expect(spy).toHaveBeenCalledWith('donor');
  });

  it('hides the remove icon when canDelete is false', () => {
    fixture.componentRef.setInput('canDelete', false);
    fixture.detectChanges();
    const icon = fixture.debugElement.query(By.css('.tag-remove'));
    expect(icon.nativeElement.classList.contains('hidden')).toBe(true);
  });

  // UX-59. Green, yellow and orange tags had white text; on amber it was about 2:1.
  it('has text of at least 4.5:1 on every color, in both themes', () => {
    const rgb = (hex: string): number[] => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    const luminance = (channels: number[]): number => {
      const [r = 0, g = 0, b = 0] = channels
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, 'tagitem.css'), 'utf8');
    const themes = readFileSync(join(here, '../../styles/themes.css'), 'utf8');
    const share = Number(css.match(/background: color-mix\(in srgb, var\(--pc-tag-color\) (\d+)%/)?.[1]) / 100;
    const values = (token: string): string[] =>
      [...themes.matchAll(new RegExp(`--color-${token}: (#[0-9a-f]{6})`, 'g'))].map((m) => m[1] ?? '');
    const [pages, texts] = [values('base-100'), values('base-content')];
    expect(share).toBeGreaterThan(0);
    expect([pages.length, texts.length]).toEqual([2, 2]);

    const steps = ['00', '33', '66', '99', 'cc', 'ff'];
    const colors = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
    for (const theme of [0, 1]) {
      const page = rgb(pages[theme] ?? '');
      const text = luminance(rgb(texts[theme] ?? ''));
      for (const color of colors) {
        const tint = luminance(rgb(color).map((v, i) => v * share + (page[i] ?? 0) * (1 - share)));
        const contrast = (Math.max(text, tint) + 0.05) / (Math.min(text, tint) + 0.05);
        expect(contrast, `${color} in theme ${theme}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  const tintOf = (color: string): string => {
    fixture.componentRef.setInput('color', color);
    fixture.detectChanges();
    const badge = fixture.debugElement.query(By.css('.badge')).nativeElement as HTMLElement;
    return badge.style.getPropertyValue('--pc-tag-color');
  };

  it('uses the color of the tag, with or without a leading #', () => {
    expect(tintOf('#ff0000')).toBe('#ff0000');
    expect(tintOf('ff0000')).toBe('#ff0000');
  });

  it('ignores an invalid color', () => {
    expect(tintOf('not-a-color')).toBe('');
  });
});
