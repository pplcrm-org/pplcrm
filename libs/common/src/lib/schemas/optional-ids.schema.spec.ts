import { describe, expect, it } from 'vitest';

import { AddConnectionObj } from './connections.schema';
import { optionalIdSchema } from './core.schema';
import { UpdatePersonsObj } from './persons.schema';
import { AddTaskObj, ReorderTasksObj, UpdateTaskObj } from './tasks.schema';
import { AddTeamObj, UpdateTeamObj } from './teams.schema';

// C6:CORE-7: "" passed the check as it was, and the database refuses it as an id.
describe('an optional reference to another record', () => {
  it('reads an emptied picker as null and leaves everything else as it is', () => {
    expect(optionalIdSchema.parse('')).toBeNull();
    expect(optionalIdSchema.parse(null)).toBeNull();
    expect(optionalIdSchema.parse(undefined)).toBeUndefined();
    expect(optionalIdSchema.parse('12')).toBe('12');
    expect(optionalIdSchema.safeParse('abc').success).toBe(false);
    expect(optionalIdSchema.safeParse(' ').success).toBe(false);
  });

  it.each([
    ['AddTaskObj', AddTaskObj, ['assigned_to', 'team_id', 'person_id']],
    ['UpdateTaskObj', UpdateTaskObj, ['assigned_to', 'team_id', 'person_id']],
    ['AddTeamObj', AddTeamObj, ['team_captain_id', 'team_lead_user_id']],
    ['UpdateTeamObj', UpdateTeamObj, ['team_captain_id', 'team_lead_user_id']],
    ['UpdatePersonsObj', UpdatePersonsObj, ['company_id', 'assigned_to']],
  ] as const)('%s uses it for each of its references', (_name, schema, fields) => {
    const blank = Object.fromEntries(fields.map((field) => [field, '']));
    expect(schema.parse({ name: 'Name', ...blank })).toMatchObject(
      Object.fromEntries(fields.map((field) => [field, null])),
    );
  });
});

// G3-3: the form sends only what was changed.
describe('UpdateTeamObj', () => {
  it('accepts a change without the name, and still refuses an empty name', () => {
    expect(UpdateTeamObj.parse({ description: 'Door knockers' })).toEqual({ description: 'Door knockers' });
    expect(UpdateTeamObj.safeParse({ name: '' }).success).toBe(false);
  });
});

describe('AddConnectionObj', () => {
  const custom = { to_person_id: '2', relation_type: 'custom' };

  it.each([undefined, null, '', '  '])('refuses a custom connection with the label %j', (custom_label) => {
    expect(AddConnectionObj.safeParse({ ...custom, custom_label }).success).toBe(false);
  });

  it('accepts a custom connection with a label, and any other connection without one', () => {
    expect(AddConnectionObj.safeParse({ ...custom, custom_label: 'Neighbour' }).success).toBe(true);
    expect(AddConnectionObj.safeParse({ to_person_id: '2', relation_type: 'spouse' }).success).toBe(true);
  });
});

// D4:1
describe('ReorderTasksObj', () => {
  const columns = [{ status: 'todo', ids: ['1', '2'] }];

  it('accepts a drag inside a column, and one that names the card that changed column', () => {
    expect(ReorderTasksObj.safeParse({ columns }).success).toBe(true);
    expect(ReorderTasksObj.safeParse({ columns, moved_id: '2' }).success).toBe(true);
  });

  it('refuses a drag between two columns that does not name the card, as an old page sends it', () => {
    const both = [...columns, { status: 'done', ids: ['3'] }];
    expect(ReorderTasksObj.safeParse({ columns: both }).success).toBe(false);
    expect(ReorderTasksObj.safeParse({ columns: both, moved_id: '3' }).success).toBe(true);
  });

  it('refuses a moved card that is in none of the columns', () => {
    expect(ReorderTasksObj.safeParse({ columns, moved_id: '3' }).success).toBe(false);
  });
});
