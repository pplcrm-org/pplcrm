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
  it('has text of at least 4.5:1 on every color', () => {
    const luminance = (color: string): number => {
      const [r = 0, g = 0, b = 0] = (color.match(/\d+/g) ?? [])
        .map((v) => Number(v) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const steps = ['00', '33', '66', '99', 'cc', 'ff'];
    const colors = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
    for (const color of [...colors, '#f59e0b', '#22c55e', '#eab308', '#757575', '#767676']) {
      fixture.componentRef.setInput('color', color);
      fixture.detectChanges();
      const style = (fixture.debugElement.query(By.css('.badge')).nativeElement as HTMLElement).style;
      const [dark = 0, light = 0] = [luminance(style.color), luminance(style.background)].sort((a, b) => a - b);
      expect((light + 0.05) / (dark + 0.05), color).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('ignores an invalid color and falls back to no background', () => {
    fixture.componentRef.setInput('color', 'not-a-color');
    fixture.detectChanges();
    const badge = fixture.debugElement.query(By.css('.badge'));
    expect(badge.nativeElement.style.background).toBe('');
  });

  it('applies a valid hex color as the background and picks a readable text color', () => {
    // Dark background -> light text
    fixture.componentRef.setInput('color', '#000000');
    fixture.detectChanges();
    const badge = fixture.debugElement.query(By.css('.badge'));
    expect(badge.nativeElement.style.background).toContain('rgb(0, 0, 0)');
    expect(badge.nativeElement.style.color).toBe('rgb(255, 255, 255)');
  });

  it('picks dark text on a light background', () => {
    fixture.componentRef.setInput('color', '#ffffff');
    fixture.detectChanges();
    const badge = fixture.debugElement.query(By.css('.badge'));
    expect(badge.nativeElement.style.color).toBe('rgb(0, 0, 0)');
  });

  it('accepts a 6-digit hex without a leading #', () => {
    fixture.componentRef.setInput('color', 'ff0000');
    fixture.detectChanges();
    const badge = fixture.debugElement.query(By.css('.badge'));
    expect(badge.nativeElement.style.background).toContain('rgb(255, 0, 0)');
  });
});
