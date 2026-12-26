import { Component, type Type, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { email, form, required } from '@angular/forms/signals';
import { describe, expect, it } from 'vitest';

import { Input } from '../input/input';
import { Select } from '../select/select';
import { Textarea } from '../textarea/textarea';

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const COMPONENTS: [string, Type<Input | Select | Textarea>][] = [
  ['pc-input', Input],
  ['pc-select', Select],
  ['pc-textarea', Textarea],
];

describe.each(COMPONENTS)('%s', (_name, component) => {
  function render(inputs: Record<string, unknown> = {}, rules: 'none' | 'required' | 'email' = 'none') {
    const fixture = TestBed.createComponent(component) as ComponentFixture<Input | Select | Textarea>;
    const field = TestBed.runInInjectionContext(
      () =>
        form(signal({ value: '' }), (p) => {
          if (rules === 'required') required(p.value);
          if (rules === 'email') email(p.value);
        }).value,
    );
    fixture.componentRef.setInput('formField', field);
    for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const control = root.querySelector('input, select, textarea') as Control;
    const described = (): string =>
      (control.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .filter(Boolean)
        .map((id) => root.querySelector(`#${id}`)?.textContent?.trim())
        .join(' | ');
    return { fixture, field, control, described, root };
  }

  it('is found by its label, and two fields never share an id', () => {
    const first = render({ label: 'First name' });
    const second = render({ label: 'Last name' });
    const label = first.root.querySelector('label[for]') as HTMLLabelElement;
    expect(label.htmlFor).toBe(first.control.id);
    expect(label.textContent?.trim()).toBe('First name');
    expect(second.control.id).not.toBe(first.control.id);
  });

  it('has a name without a visible label too, which stays when the placeholder is gone', () => {
    expect(render({ ariaLabel: 'Tag name', placeholder: 'e.g. Donor' }).control.getAttribute('aria-label')).toBe(
      'Tag name',
    );
    expect(render({ placeholder: 'City' }).control.getAttribute('aria-label')).toBe('City');
    expect(render({ label: 'City', placeholder: 'Ottawa' }).control.hasAttribute('aria-label')).toBe(false);
  });

  it('says it is required when the form requires it or the page says so', () => {
    for (const { control, root } of [
      render({ label: 'Name' }, 'required'),
      render({ label: 'Name', required: true }),
    ]) {
      expect(control.getAttribute('aria-required')).toBe('true');
      expect(root.querySelector('label[for] [aria-hidden]')?.textContent).toBe('*');
    }
    const optional = render({ label: 'Name' });
    expect(optional.control.hasAttribute('aria-required')).toBe(false);
    expect(optional.root.textContent).not.toContain('*');
  });

  it('reads out the error once the user has been in the field, also when the rule has no text', () => {
    const { fixture, field, control, described } = render({ label: 'Name', hint: 'As on the ballot' }, 'required');
    expect(control.hasAttribute('aria-invalid')).toBe(false);
    expect(described()).toBe('As on the ballot');

    field().markAsTouched();
    fixture.detectChanges();
    expect(control.getAttribute('aria-invalid')).toBe('true');
    expect(described()).toBe('As on the ballot | Fill in this field.');
  });

  it('reads out an error the page found itself, and only while there is one', () => {
    const { fixture, control, described } = render({ label: 'Page address', error: 'That address is in use.' });
    expect(control.getAttribute('aria-invalid')).toBe('true');
    expect(described()).toBe('That address is in use.');
    fixture.componentRef.setInput('error', null);
    fixture.detectChanges();
    expect(control.hasAttribute('aria-invalid')).toBe(false);
    expect(control.hasAttribute('aria-describedby')).toBe(false);
  });

  it('passes the autofill setting to the real control', () => {
    expect(render({ autocomplete: 'given-name' }).control.getAttribute('autocomplete')).toBe('given-name');
    expect(render().control.hasAttribute('autocomplete')).toBe(false);
  });
});

it.each([
  ['pc-input', Input],
  ['pc-textarea', Textarea],
] as [string, Type<Input | Textarea>][])(
  '%s shows what the form holds and gives it what is typed',
  (_name, component) => {
    const model = signal({ value: 'Ada' });
    const fixture = TestBed.createComponent(component) as ComponentFixture<Input | Textarea>;
    fixture.componentRef.setInput('formField', TestBed.runInInjectionContext(() => form(model)).value);
    fixture.detectChanges();
    const control = (fixture.nativeElement as HTMLElement).querySelector('input, textarea') as HTMLInputElement;
    expect(control.value).toBe('Ada');

    control.value = 'Grace';
    control.dispatchEvent(new Event('input'));
    expect(model()).toEqual({ value: 'Grace' });

    model.set({ value: '' });
    fixture.detectChanges();
    expect(control.value).toBe('');
  },
);

@Component({
  imports: [Select],
  template: `
    <pc-select label="Office" placeholder="Choose an office" [formField]="office.value">
      <option value="mayor">Mayor</option>
      <option value="councillor">Councillor</option>
    </pc-select>
  `,
})
class OfficeHost {
  public readonly model = signal({ value: 'mayor' });
  protected readonly office = form(this.model);
}

it('pc-select shows what the form holds, gives it what is chosen, and offers no choice as empty', () => {
  const fixture = TestBed.createComponent(OfficeHost);
  fixture.detectChanges();
  const { model } = fixture.componentInstance;
  const select = (fixture.nativeElement as HTMLElement).querySelector('select') as HTMLSelectElement;
  const choose = (text: string): void => {
    select.selectedIndex = [...select.options].findIndex((option) => option.text === text);
    select.dispatchEvent(new Event('input'));
  };
  expect(select.value).toBe('mayor');

  choose('Councillor');
  expect(model()).toEqual({ value: 'councillor' });
  choose('Choose an office');
  expect(model()).toEqual({ value: '' });
});
