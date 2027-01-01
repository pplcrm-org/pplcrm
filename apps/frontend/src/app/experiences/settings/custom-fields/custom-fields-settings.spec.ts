import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { CUSTOM_FIELD_LIMIT, type CustomField } from '@common';
import { MEMBER_NUMBER, SHIRT } from '@frontend/testing/custom-fields';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CustomFieldsService } from '../../../services/custom-fields.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CustomFieldsSettings } from './custom-fields-settings';

describe('the custom fields page', () => {
  let fixture: ComponentFixture<CustomFieldsSettings>;
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const dialogs = { confirm: vi.fn(), alert: vi.fn() };
  const service = {
    load: vi.fn(),
    usesOf: vi.fn(),
    add: vi.fn(),
    update: vi.fn(),
    reorder: vi.fn(),
    delete: vi.fn(),
  };

  const page = (): HTMLElement => fixture.nativeElement;
  const settle = async (): Promise<void> => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const button = (name: string): HTMLButtonElement | undefined =>
    [...page().querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent)?.trim() === name,
    );
  const press = async (name: string): Promise<void> => {
    const target = button(name);
    if (!target) throw new Error(`There is no button “${name}”.`);
    target.click();
    await settle();
  };
  const fill = async (label: string, value: string): Promise<void> => {
    const caption = [...page().querySelectorAll('label')].find((l) => l.textContent?.trim().startsWith(label));
    const control = page().querySelector<HTMLInputElement>(`#${caption?.htmlFor}`);
    if (!control) throw new Error(`There is no field “${label}”.`);
    control.value = value;
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input'));
    control.dispatchEvent(new Event('input'));
    await settle();
  };
  const submit = async (): Promise<void> => {
    page()
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  };

  async function open(fields: readonly CustomField[]): Promise<void> {
    service.load.mockResolvedValue(fields);
    TestBed.configureTestingModule({
      imports: [CustomFieldsSettings],
      providers: [
        { provide: CustomFieldsService, useValue: service },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: dialogs },
      ],
    });
    fixture = TestBed.createComponent(CustomFieldsSettings);
    fixture.detectChanges();
    await settle();
  }

  beforeEach(() => vi.resetAllMocks());

  it('lists the fields with their type and says how many are used', async () => {
    await open([MEMBER_NUMBER, SHIRT]);
    expect(page().textContent).toContain(`2 of ${CUSTOM_FIELD_LIMIT} used`);
    expect(page().textContent).toContain('Dropdown: S, M');
  });

  it('adds a dropdown with one choice per line', async () => {
    await open([]);
    await press('Add field');
    await fill('Field name', ' Shirt ');
    await fill('Type', 'choice');
    await fill('Choices', 'S\n\n M \n');
    await submit();
    expect(service.add).toHaveBeenCalledWith({ name: 'Shirt', field_type: 'choice', choices: ['S', 'M'] });
    expect(page().querySelector('form')).toBeNull();
  });

  it('does not save a field without a name, or a dropdown without choices', async () => {
    await open([]);
    await press('Add field');
    await submit();
    await fill('Field name', 'Shirt');
    await fill('Type', 'choice');
    await submit();
    expect(service.add).not.toHaveBeenCalled();
    expect(page().textContent).toContain('Add at least one choice');
  });

  it('offers another field at 19 and none at 20', async () => {
    const fields = Array.from({ length: CUSTOM_FIELD_LIMIT }, (_, i) => ({
      ...MEMBER_NUMBER,
      id: `${i}`,
      name: `F${i}`,
    }));
    await open(fields.slice(1));
    expect(button('Add field')).toBeDefined();
    service.load.mockResolvedValue(fields);
    await press('Move F1 down');
    expect(button('Add field')).toBeUndefined();
  });

  it('keeps the form open with the reason when the server refuses', async () => {
    await open([SHIRT]);
    service.update.mockRejectedValue(new Error('refused'));
    await press('Edit');
    await submit();
    expect(service.update).toHaveBeenCalledWith({ id: '9', name: 'Shirt', choices: ['S', 'M'] });
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(page().querySelector('form')).not.toBeNull();
  });

  it('sends the whole new order', async () => {
    await open([MEMBER_NUMBER, SHIRT]);
    await press('Move Shirt up');
    expect(service.reorder).toHaveBeenCalledWith(['9', '7']);
  });

  it('names the lists and automations that use a field instead of deleting it', async () => {
    await open([SHIRT]);
    service.usesOf.mockResolvedValue({ lists: ['Volunteers in M'], automations: ['Order shirts'], people: 4 });
    await press('Delete');
    expect(dialogs.alert.mock.calls[0]?.[0].message).toContain(
      'these lists and automations first: Volunteers in M, Order shirts',
    );
    expect(service.delete).not.toHaveBeenCalled();
  });

  it('says how many people lose a value, and deletes only after a yes', async () => {
    await open([SHIRT]);
    service.usesOf.mockResolvedValue({ lists: [], automations: [], people: 4 });
    dialogs.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await press('Delete');
    expect(dialogs.confirm.mock.calls[0]?.[0].message).toContain('4 people');
    expect(service.delete).not.toHaveBeenCalled();
    await press('Delete');
    expect(service.delete).toHaveBeenCalledWith('9');
  });
});
