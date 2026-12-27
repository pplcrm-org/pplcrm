import type { PcIconNameType } from '@icons/icons.index';
import type { DateFormatService } from '../../shared/services/date-format.service';
import { isCalendarDayField, isEventTimeField } from './event-time-fields';

/** What a kind of record is called on the screen, by the name of its table or by the word the log stores. */
const RECORD_WORDS: Readonly<Record<string, string>> = {
  authusers: 'user',
  boundary_sets: 'map',
  campaign_join_codes: 'join link',
  companies: 'company',
  companion_volunteers: 'volunteer',
  delivery_request: 'delivery request',
  delivery_requests: 'delivery request',
  event_registrations: 'event registration',
  people: 'person',
  persons: 'person',
  settings: 'workspace settings',
  tasks_archived: 'task',
  user_activity: 'activity log',
  volunteer_event: 'shift',
  volunteer_events: 'shift',
  volunteer_shift: 'shift sign-up',
  volunteer_shifts: 'shift sign-up',
  web_form: 'form',
  web_forms: 'form',
  workflow: 'automation',
  workflows: 'automation',
};

export function recordWord(entity: string | null | undefined): string {
  const stored = (entity ?? '').toLowerCase();
  if (!stored) return 'record';
  return RECORD_WORDS[stored] ?? stored.replaceAll('_', ' ').replace(/s$/, '');
}

/** The past tense of the words the log stores. Any other word reads "updated". */
export const ACTIVITY_VERBS: Readonly<Record<string, string>> = {
  create: 'created',
  update: 'updated',
  delete: 'deleted',
  import: 'imported',
  export: 'exported',
  close: 'closed',
  reopen: 'reopened',
  submission: 'submitted',
  submit: 'submitted',
  signup: 'signed up for',
  send: 'sent',
  email: 'emailed',
  call: 'logged a call with',
  door_knock: 'logged a door knock at',
  note: 'added a note to',
  meeting: 'logged a meeting with',
};

const ICONS: Readonly<Record<string, PcIconNameType>> = {
  create: 'plus',
  update: 'pencil-square',
  delete: 'trash',
  merge: 'merge',
  import: 'arrow-up-tray',
  export: 'arrow-down-tray',
  assign: 'user-plus',
  unassign: 'user-circle',
  close: 'check-circle',
  reopen: 'arrow-path',
  call: 'phone',
  door_knock: 'map-pin',
  note: 'envelope',
  meeting: 'user-group',
};

export function activityIcon(activity: string): PcIconNameType {
  return ICONS[activity] ?? 'information-circle';
}

/** The columns whose name is not what the field is called on the screen. */
const FIELD_WORDS: Readonly<Record<string, string>> = {
  apt: 'unit',
  definition: 'rules',
  due_at: 'due date',
  email2: 'secondary email',
  is_dynamic: 'type',
  street1: 'street',
  street2: 'second address line',
  street_num: 'street number',
  zip: 'postal code',
};

/** Columns the system keeps for itself. A change to one of them is not something a person did. */
const TECHNICAL_FIELDS: ReadonlySet<string> = new Set([
  'enrichment',
  'formatted_address',
  'geocoded_at',
  'geocoding_error',
  'geocoding_status',
  'last_refreshed_at',
  'lat',
  'list_size',
  'lng',
  'place_id',
  'public_id',
  'slug',
  'system_key',
]);

/** The states of a background job, such as a list that is filled again. */
const JOB_STATES: ReadonlySet<unknown> = new Set(['idle', 'refreshing', 'queued', 'processing']);

/** A moment as the database writes it, e.g. 2026-12-23T02:10:02.881Z. */
const ISO_MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
/** A stored choice, such as `in_progress`. */
const STORED_CHOICE = /^[a-z]+(_[a-z]+)+$/;
const LONGEST_VALUE = 40;

interface FieldChange {
  from: unknown;
  to: unknown;
  /** The names of the two records, when the change is from one record to another. */
  from_name?: unknown;
  to_name?: unknown;
}

function isFieldChange(value: unknown): value is FieldChange {
  return typeof value === 'object' && value !== null && 'from' in value && 'to' in value;
}

const isBlank = (value: unknown): boolean => value === null || value === undefined || value === '';

/** The value in words, or null when a reader could make nothing of it, such as a number that only names a row. */
function valueText(field: string, value: unknown, dates: DateFormatService): string | null {
  if (field.endsWith('_id') || field === 'assigned_to' || (typeof value === 'object' && !(value instanceof Date))) {
    return null;
  }
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  const text = String(value);
  if (isEventTimeField(field)) return dates.formatDateTime(text);
  if (isCalendarDayField(field)) return dates.formatDay(text, 'compact');
  if (ISO_MOMENT.test(text) && !Number.isNaN(Date.parse(text))) return dates.formatDateTime(text, 'compact');
  const words = STORED_CHOICE.test(text) ? text.replaceAll('_', ' ') : text;
  return words.length > LONGEST_VALUE ? `“${words.slice(0, LONGEST_VALUE).trimEnd()}…”` : `“${words}”`;
}

/**
 * What an update changed, to stand behind "updated this person": ` (changed first name from “Jane” to “Janet”,
 * set mobile to “555 0100”)`. Empty when nothing changed that a reader would recognise.
 */
export function describeChanges(changes: unknown, dates: DateFormatService): string {
  if (typeof changes !== 'object' || changes === null) return '';
  const parts = Object.entries(changes).flatMap(([field, change]) => {
    if (!isFieldChange(change) || TECHNICAL_FIELDS.has(field)) return [];
    const isNamed = 'to_name' in change;
    const [from, to] = isNamed ? [change.from_name, change.to_name] : [change.from, change.to];
    if (field === 'status' && (JOB_STATES.has(from) || JOB_STATES.has(to))) return [];
    const name = FIELD_WORDS[field] ?? field.replace(/_id$/, '').replaceAll('_', ' ');
    if (isBlank(to)) return isBlank(from) ? [] : [`cleared ${name}`];
    const shownField = isNamed ? name : field;
    const after = valueText(shownField, to, dates);
    if (after === null) return [`changed ${name}`];
    const before = isBlank(from) ? null : valueText(shownField, from, dates);
    return [before === null ? `set ${name} to ${after}` : `changed ${name} from ${before} to ${after}`];
  });
  return parts.length ? ` (${parts.join(', ')})` : '';
}
