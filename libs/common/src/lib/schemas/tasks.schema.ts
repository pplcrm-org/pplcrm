import { z } from 'zod';
import { MAX_BULK_IDS, nameSchema, notesSchema, idSchema, optionalIdSchema } from './core.schema';
import { isSafeRedirectUrl } from './web-forms.schema';

/**
 * Canonical task status vocabulary (spec §4). This is the single source of truth —
 * every layer (DB check constraint, Zod schemas, backend queries, frontend board/list)
 * derives from this list. Do not hand-roll a parallel status array anywhere.
 *
 * `waiting` replaces the old `blocked` name (board column is "Waiting", with an
 * optional waiting-reason line on the card/row). `archived` absorbs the old `canceled`
 * state — a canceled task is, in practice, a task nobody is coming back to, which is
 * exactly what "archived" already means in this app (hidden from the active views,
 * reachable via the grid's Archived toggle). See the 2026-07-07 migration that
 * normalizes existing rows to this vocabulary.
 */
export const TASK_STATUSES = ['todo', 'in_progress', 'waiting', 'done', 'archived'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** The four board columns (spec §4) — `archived` sits outside the active workflow. */
export const TASK_BOARD_STATUSES = ['todo', 'in_progress', 'waiting', 'done'] as const;
export type TaskBoardStatus = (typeof TASK_BOARD_STATUSES)[number];

/** Statuses that count as "open" for SLA-breach and count-sentence purposes. */
export const TASK_OPEN_STATUSES = ['todo', 'in_progress', 'waiting'] as const;

/** `sortModel.colId` for "open tasks first", for a page that loads only the first tasks of the workspace. */
export const TASK_OPEN_FIRST_SORT = 'open_first';

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  waiting: 'Waiting',
  done: 'Done',
  archived: 'Archived',
};

/** Type guard — narrows an unknown/loosely-typed status string to the canonical vocabulary. */
export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && (TASK_STATUSES as readonly string[]).includes(value);
}

/** Type guard for the four board columns specifically (excludes `archived`). */
export function isTaskBoardStatus(value: unknown): value is TaskBoardStatus {
  return typeof value === 'string' && (TASK_BOARD_STATUSES as readonly string[]).includes(value);
}

const taskStatusEnum = z.enum(TASK_STATUSES);
const taskPriorityEnum = z.enum(['low', 'medium', 'high', 'urgent']);

/**
 * A date of a task that an update can also remove. null, or the "" of an emptied date field, removes
 * it; leaving the field out changes nothing.
 */
const removableDate = z.preprocess((val) => (val === '' ? null : val), z.coerce.date().nullable().optional());

export const AddTaskObj = z.object({
  name: nameSchema('Task name', 200),
  details: z.string().trim().max(10000, 'Details too long').optional(),
  due_at: z.preprocess((val) => (val === '' || val === null ? undefined : val), z.coerce.date().optional()),
  status: taskStatusEnum.default('todo').optional(),
  priority: taskPriorityEnum.optional(),
  completed_at: z.preprocess((val) => (val === '' || val === null ? undefined : val), z.coerce.date().optional()),
  position: z.number().int().optional(),
  assigned_to: optionalIdSchema,
  team_id: optionalIdSchema,
  person_id: optionalIdSchema,
});

export const TasksObj = z.object({
  id: z.string(),
  name: z.string(),
  details: z.string().optional(),
  due_at: z.coerce.date().optional(),
  status: taskStatusEnum.nullable().optional(),
  priority: taskPriorityEnum.nullable().optional(),
  completed_at: z.coerce.date().optional(),
  position: z.number().int().optional(),
  assigned_to: z.string().nullable().optional(),
  team_id: z.string().nullable().optional(),
  person_id: z.string().nullable().optional(),
});

export const UpdateTaskObj = z.object({
  name: nameSchema('Task name', 200).optional(),
  details: notesSchema,
  due_at: removableDate,
  status: taskStatusEnum.optional(),
  priority: taskPriorityEnum.optional(),
  completed_at: removableDate,
  position: z.number().int().optional(),
  assigned_to: optionalIdSchema,
  team_id: optionalIdSchema,
  person_id: optionalIdSchema,
});

/** One change made to every selected task: a new assignee, a new due date or a new status. */
export const BulkUpdateTasksObj = z.object({
  ids: z.array(idSchema).min(1, 'Select at least one task').max(MAX_BULK_IDS, 'Too many tasks selected'),
  data: z
    .object({
      assigned_to: optionalIdSchema,
      due_at: removableDate,
      status: z.enum(TASK_BOARD_STATUSES).optional(),
    })
    .refine((data) => Object.values(data).some((value) => value !== undefined), {
      message: 'Choose what to change',
    }),
});

/**
 * Board drag-and-drop persistence (spec §4). One drop touches one or two board
 * columns: dragging within a column re-seats that single column; dragging across
 * two columns re-seats the source and target. Each column lists its cards in the
 * new top-to-bottom order — the backend writes `position = index` per id, all in one
 * transaction. `archived` is not a board column, so only the four `TASK_BOARD_STATUSES`
 * are accepted.
 *
 * `moved_id` is the card that was dragged to another column: the only card whose `status`
 * the drop changes. Leave it out for a drag inside one column. The other cards are listed
 * as the sender's page last loaded them, and somebody else may have moved them since.
 */
export const ReorderTasksObj = z
  .object({
    columns: z
      .array(
        z.object({
          status: z.enum(TASK_BOARD_STATUSES),
          ids: z
            .array(idSchema)
            .min(1, 'A column must list at least one task')
            .max(1000, 'Too many tasks in one column'),
        }),
      )
      .min(1, 'At least one column is required')
      .max(2, 'A single drop touches at most two columns'),
    moved_id: idSchema.optional(),
  })
  .refine(({ columns, moved_id }) => moved_id === undefined || columns.some((col) => col.ids.includes(moved_id)), {
    message: 'The moved task must be in one of the columns',
    path: ['moved_id'],
  })
  // Two columns are only sent when a card went from one to the other. A page that was loaded before
  // `moved_id` existed does not name it; without this check its drag would seem saved and change nothing.
  .refine(({ columns, moved_id }) => columns.length < 2 || moved_id !== undefined, {
    message: 'Reload the page, then move the task again',
    path: ['moved_id'],
  });

/** Subtask drag-to-reorder (task detail): the full ordered id list for one task. */
export const ReorderSubtasksObj = z.object({
  task_id: idSchema,
  ids: z.array(idSchema).min(1, 'At least one subtask is required').max(1000, 'Too many subtasks'),
});

/** The longest web address a task keeps. */
const MAX_LINK_LENGTH = 2048;

/**
 * A link added to a task: a name and a web address. It is stored as a task attachment without a type or a
 * size, because no file is uploaded. Older attachments can have no address.
 */
export const AddTaskLinkObj = z.object({
  task_id: idSchema,
  filename: z.string().trim().min(1, 'Enter a name for the link.').max(255, 'Enter a shorter name for the link.'),
  url: z
    .string()
    .trim()
    .max(MAX_LINK_LENGTH, 'That address is too long.')
    .refine(isSafeRedirectUrl, 'Enter an address that starts with http:// or https://.'),
});

/** `today` is the user's own calendar date (YYYY-MM-DD): a task is overdue from the day after its due date. */
export const TaskSummaryCountsObj = z.object({ today: z.string().date().optional() }).optional();

export type BulkUpdateTasksType = z.infer<typeof BulkUpdateTasksObj>;
export type ReorderTasksType = z.infer<typeof ReorderTasksObj>;
export type ReorderSubtasksType = z.infer<typeof ReorderSubtasksObj>;
