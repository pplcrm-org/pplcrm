import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { CAN_WRITE } from '../../write-access';
import { FormActions } from './form-actions';
import type { SignalFormRoot } from './form-actions';

/** A stand-in for a signal-forms root, as far as FormActions uses it. */
function fakeSignalForm() {
  const reset = vi.fn();
  const root: SignalFormRoot = () => ({ reset });
  return { root, reset };
}

describe('FormActions', () => {
  let fixture: ComponentFixture<FormActions>;
  let component: FormActions;
  const navigate = vi.fn().mockResolvedValue(true);
  const canWrite = signal(true);

  const saveButton = (): HTMLButtonElement =>
    fixture.debugElement.query(By.css('button.btn-primary:not(.btn-soft, .btn-outline)'))
      .nativeElement as HTMLButtonElement;

  beforeEach(async () => {
    navigate.mockClear();
    canWrite.set(true);
    await TestBed.configureTestingModule({
      imports: [FormActions],
      providers: [
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => null } } } },
        { provide: Router, useValue: { navigate } },
        { provide: CAN_WRITE, useValue: canWrite },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FormActions);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('isLoading', false);
  });

  it('keeps Save enabled when no signalForm is provided (plain button bar, e.g. list-view)', () => {
    fixture.detectChanges();
    expect(saveButton().disabled).toBe(false);
  });

  it('turns Save off only while something runs or the page says so, never because of the form', () => {
    fixture.componentRef.setInput('signalForm', fakeSignalForm().root);
    fixture.detectChanges();
    expect(saveButton().disabled).toBe(false);

    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    expect(saveButton().disabled).toBe(true);

    fixture.componentRef.setInput('disabled', false);
    fixture.componentRef.setInput('isLoading', true);
    fixture.detectChanges();
    expect(saveButton().disabled).toBe(true);
  });

  it('offers a Viewer no buttons, and no saving by key', () => {
    let saves = 0;
    component.btn1Clicked.subscribe(() => (saves += 1));
    fixture.componentRef.setInput('signalForm', fakeSignalForm().root);
    canWrite.set(false);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('button')).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true }));
    expect(saves).toBe(0);
  });

  describe('Cmd+S and Ctrl+S', () => {
    const press = (init: KeyboardEventInit): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true, ...init });
      document.dispatchEvent(event);
      return event;
    };
    let saves: number;

    beforeEach(() => {
      saves = 0;
      component.btn1Clicked.subscribe(() => (saves += 1));
    });

    it('save the form, instead of the page as a file', () => {
      fixture.componentRef.setInput('signalForm', fakeSignalForm().root);
      fixture.detectChanges();
      expect(press({ metaKey: true }).defaultPrevented).toBe(true);
      expect(press({ ctrlKey: true, key: 'S' }).defaultPrevented).toBe(true);
      expect(saves).toBe(2);
    });

    it('do nothing while a save runs, while the key is held, or behind an open dialog', () => {
      fixture.componentRef.setInput('signalForm', fakeSignalForm().root);
      fixture.componentRef.setInput('isLoading', true);
      fixture.detectChanges();
      expect(press({ metaKey: true }).defaultPrevented).toBe(true);

      fixture.componentRef.setInput('isLoading', false);
      press({ metaKey: true, repeat: true });
      const dialog = document.body.appendChild(document.createElement('dialog'));
      dialog.setAttribute('open', '');
      press({ metaKey: true });
      dialog.remove();
      expect(saves).toBe(0);
    });

    it('leave other keys, and pages without a form, alone', () => {
      fixture.detectChanges();
      expect(press({ metaKey: true }).defaultPrevented).toBe(false);
      fixture.componentRef.setInput('signalForm', fakeSignalForm().root);
      expect(press({}).defaultPrevented).toBe(false);
      expect(press({ metaKey: true, shiftKey: true }).defaultPrevented).toBe(false);
      expect(saves).toBe(0);
    });
  });

  it('emits btn1Clicked with a callback that navigates back when Save was clicked', () => {
    const form = fakeSignalForm();
    fixture.componentRef.setInput('signalForm', form.root);
    const emitted: (() => void)[] = [];
    component.btn1Clicked.subscribe((done) => emitted.push(done));
    fixture.detectChanges();

    saveButton().click();
    expect(emitted).toHaveLength(1);

    emitted[0]();
    expect(navigate).toHaveBeenCalledWith(['../'], { relativeTo: expect.anything() });
    expect(form.reset).not.toHaveBeenCalled();
  });

  it('emits btn1Clicked with a callback that resets (and stays) when "Save & add more" was clicked', () => {
    const form = fakeSignalForm();
    fixture.componentRef.setInput('signalForm', form.root);
    const emitted: (() => void)[] = [];
    component.btn1Clicked.subscribe((done) => emitted.push(done));
    fixture.detectChanges();

    // buttonsToShow defaults to 'three'
    const addMore = fixture.debugElement.query(By.css('button.btn-primary.btn-soft'));
    (addMore.nativeElement as HTMLButtonElement).click();
    expect(emitted).toHaveLength(1);

    emitted[0]();
    expect(form.reset).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    ['between Cancel and the button of the page', true, 'btn-soft', 'btn-outline'],
    ['without Cancel', false, 'btn-outline', 'btn-soft'],
  ])('steps Save back %s', (_where, showCancel, has, hasNot) => {
    fixture.componentRef.setInput('buttonsToShow', 'two');
    fixture.componentRef.setInput('btn1Primary', false);
    fixture.componentRef.setInput('showCancel', showCancel);
    fixture.detectChanges();
    const save = fixture.debugElement.query(By.css('button.btn-primary')).nativeElement as HTMLButtonElement;
    expect(save.classList).toContain(has);
    expect(save.classList).not.toContain(hasNot);
  });

  it('emits deleteClicked when the delete button is clicked', () => {
    fixture.componentRef.setInput('showDelete', true);
    const deleteSpy = vi.fn();
    component.deleteClicked.subscribe(deleteSpy);
    fixture.detectChanges();

    const deleteButton = fixture.debugElement.query(By.css('button.btn-error')).nativeElement as HTMLButtonElement;
    deleteButton.click();
    expect(deleteSpy).toHaveBeenCalledTimes(1);
  });

  it('navigates back when Cancel is clicked', () => {
    fixture.detectChanges();
    const cancelButton = fixture.debugElement.query(By.css('button.btn-accent')).nativeElement as HTMLButtonElement;
    cancelButton.click();
    expect(navigate).toHaveBeenCalledWith(['../'], { relativeTo: expect.anything() });
  });
});
