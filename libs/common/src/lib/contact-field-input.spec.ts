import { describe, expect, it } from 'vitest';
import { contactFieldInput } from './contact-field-input';

describe('contactFieldInput', () => {
  it('asks for a phone number with the number pad and saved contact details', () => {
    expect(contactFieldInput('mobile')).toEqual({ type: 'tel', autocomplete: 'tel' });
    expect(contactFieldInput('email')).toEqual({ type: 'email', autocomplete: 'email' });
    expect(contactFieldInput('zip').autocomplete).toBe('postal-code');
  });

  it.each(['custom_question', 'constructor', ''])('makes no suggestion for %j', (key) => {
    expect(contactFieldInput(key)).toEqual({ type: 'text', autocomplete: null });
  });
});
