import { z } from 'zod';

/**
 * Builds inputs for a tRPC procedure from its own Zod schema, so that one spec can call every procedure
 * of the router. The caller decides which record an id field names; every other field gets a plain value
 * of the right type.
 */
interface Shape {
  type?: string | string[];
  properties?: Record<string, Shape>;
  required?: string[];
  items?: Shape;
  anyOf?: Shape[];
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  exclusiveMinimum?: number;
}

/** The value for an id field, or undefined when the field is not an id the caller knows. */
export type ResolveId = (field: string) => string | string[] | undefined;

/** The name `resolveId` gets for an input that is not an object, and for the fields `id` and `ids`. */
export const MAIN_RECORD = 'id';

/** Fields that a plain value would make invalid or empty: nested definitions, searches and grid filters. */
const LEFT_OUT = new Set([
  'activity',
  'advancedFilterModel',
  'definition',
  'entity',
  'filterModel',
  'listId',
  'metadata',
  'options',
  'searchStr',
  'userId',
]);

const PAST_DAY = '2026-01-15';

function toShape(schema: z.ZodType): Shape {
  return z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' }) as Shape;
}

function isObject(shape: Shape): boolean {
  return shape.properties !== undefined;
}

function sampleText(field: string): string {
  if (field === 'colId') return 'id';
  if (/color/i.test(field)) return '#112233';
  if (/slug/i.test(field)) return 'sweep-slug';
  if (/email|^to$/i.test(field)) return 'sweep@example.com';
  if (/_date|date$|_at$|^from$|^to$/i.test(field)) return PAST_DAY;
  if (/url/i.test(field)) return 'https://example.com/';
  if (/country/i.test(field)) return 'CA';
  if (/state|province/i.test(field)) return 'BC';
  return 'Sweep';
}

function sample(shape: Shape, field: string, resolveId: ResolveId, all: boolean): unknown {
  if (shape.enum) return shape.enum[0];
  const id = resolveId(field);
  const known = shape.anyOf?.find((s) => s.type !== 'null') ?? shape;
  if (id !== undefined && !isObject(known)) {
    if (known.type === 'array') return Array.isArray(id) ? id : [id];
    return Array.isArray(id) ? id[0] : id;
  }
  if (shape.anyOf) return sample(known, field, resolveId, all);
  if (shape.const !== undefined) return shape.const;
  if (shape.properties) return sampleObject(shape, resolveId, all);
  const type = Array.isArray(shape.type) ? shape.type[0] : shape.type;
  switch (type) {
    case 'string':
      return sampleText(field);
    case 'integer':
    case 'number':
      return Math.max(shape.minimum ?? 1, (shape.exclusiveMinimum ?? 0) + 1);
    case 'boolean':
      return true;
    case 'array':
      return shape.items && isObject(shape.items) ? [sample(shape.items, field, resolveId, all)] : [];
    case 'object':
      return {};
    default:
      // A date: Zod cannot describe it, so the shape is empty.
      return /end/i.test(field) ? new Date('2027-01-16T12:00:00Z') : new Date('2027-01-15T12:00:00Z');
  }
}

function sampleObject(shape: Shape, resolveId: ResolveId, all: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, child] of Object.entries(shape.properties ?? {})) {
    const required = shape.required?.includes(field) ?? false;
    if (!required && (!all || LEFT_OUT.has(field)) && !(isObject(child) && !LEFT_OUT.has(field))) continue;
    const value = sample(child, field, resolveId, all);
    if (value !== undefined) out[field] = value;
  }
  return out;
}

/**
 * The inputs to try: only the required fields, and every field. A procedure without an input gets one
 * call with `undefined`.
 */
export function sampleInputs(schemas: readonly unknown[], resolveId: ResolveId): unknown[] {
  if (schemas.length === 0) return [undefined];
  const [first] = schemas;
  if (!(first instanceof z.ZodType)) return [undefined];
  const shape = toShape(first);
  const forms = shape.anyOf?.some(isObject) ? shape.anyOf : [shape];
  const inputs = forms.flatMap((form) => [
    sample(form, MAIN_RECORD, resolveId, false),
    sample(form, MAIN_RECORD, resolveId, true),
  ]);
  return [...new Map(inputs.map((input) => [JSON.stringify(input), input])).values()];
}
