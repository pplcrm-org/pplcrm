import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FilePicker, isAcceptedFile } from './file-picker';

const CSV = new File(['a,b'], 'people.csv', { type: 'text/csv' });
const PHOTO = new File(['x'], 'photo.png', { type: 'image/png' });

describe('FilePicker', () => {
  let fixture: ComponentFixture<FilePicker>;
  let picked: ReturnType<typeof vi.fn>;
  let removed: ReturnType<typeof vi.fn>;
  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(FilePicker);
    fixture.componentRef.setInput('label', 'CSV file');
    fixture.componentRef.setInput('accept', '.csv,text/csv');
    picked = vi.fn();
    removed = vi.fn();
    fixture.componentInstance.picked.subscribe(picked);
    fixture.componentInstance.removed.subscribe(removed);
    fixture.detectChanges();
  });

  function drop(file: File): Event {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } });
    host().querySelector('label')?.dispatchEvent(event);
    fixture.detectChanges();
    return event;
  }

  it('hands over a dropped file and keeps the browser from opening it', () => {
    expect(drop(CSV).defaultPrevented).toBe(true);
    expect(picked).toHaveBeenCalledWith(CSV);
  });

  it('refuses a dropped file of another kind and says so, until a right one is chosen', () => {
    drop(PHOTO);
    expect(picked).not.toHaveBeenCalled();
    expect(host().querySelector('[role=alert]')?.textContent).toContain('can’t be used here');
    drop(CSV);
    expect(host().querySelector('[role=alert]')).toBeNull();
  });

  it('takes nothing while it is off', () => {
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    drop(CSV);
    expect(picked).not.toHaveBeenCalled();
  });

  it('shows the chosen file, and the button beside it removes it', () => {
    fixture.componentRef.setInput('fileName', 'people.csv');
    fixture.componentRef.setInput('fileNote', '318 rows');
    fixture.detectChanges();
    expect(host().textContent).toContain('people.csv');
    expect(host().textContent).toContain('318 rows');
    host().querySelector<HTMLButtonElement>('button[aria-label="Remove people.csv"]')?.click();
    expect(removed).toHaveBeenCalledOnce();
  });
});

it.each([
  ['image/*', PHOTO, true],
  ['image/*', CSV, false],
  ['.csv', new File([''], 'PEOPLE.CSV'), true],
  ['.geojson, application/json', new File([''], 'map', { type: 'application/json' }), true],
  ['', CSV, true],
])('with accept "%s"', (accept, file, expected) => {
  expect(isAcceptedFile(file, accept)).toBe(expected);
});
