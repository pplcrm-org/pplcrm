import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { UpdatePersonsObj, dbIdSchema } from '@common';

import { validationMessageFor } from './validation-message';

function messageFor(schema: z.ZodType, value: unknown): string | undefined {
  const result = schema.safeParse(value);
  if (result.success) throw new Error('expected the value to be refused');
  return validationMessageFor(result.error);
}

describe('validationMessageFor', () => {
  it('gives the reason for a wrong email address typed into the people grid', () => {
    expect(messageFor(UpdatePersonsObj, { email: 'nope' })).toBe('Enter a valid email address.');
  });

  // Built by Zod itself, so that an upgrade which rewords its texts fails here.
  it.each<[string, z.ZodType, unknown]>([
    ['type', z.string(), undefined],
    ['literal', z.literal('a'), 'b'],
    ['option', z.enum(['a', 'b']), 'c'],
    ['too small', z.number().min(5), 1],
    ['too big', z.string().max(1), 'abc'],
    ['format', z.uuid(), 'x'],
    ['pattern', z.string().regex(/^a$/), 'b'],
    ['multiple', z.number().multipleOf(2), 3],
    ['unknown key', z.strictObject({}), { a: 1 }],
    ['union', z.union([z.string(), z.number()]), true],
    ['discriminator', z.discriminatedUnion('t', [z.object({ t: z.literal('a') })]), { t: 'b' }],
    ['refinement', z.string().refine(() => false), 'a'],
    ['record key', z.record(z.enum(['a']), z.string()), { b: 'x' }],
    ['our own id rule', dbIdSchema, 'abc'],
  ])('does not pass on a text that is not written for people: %s', (_kind, schema, value) => {
    expect(messageFor(schema, value)).toBeUndefined();
  });

  it('skips such a text to find one that says what to correct', () => {
    const schema = z.object({ a: z.string(), b: z.string().min(1, 'Name is required') });
    expect(messageFor(schema, { b: '' })).toBe('Name is required');
  });
});
