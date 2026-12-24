import type { HelpArticle } from '../help-types';

export const PRODUCTIVITY_ARTICLES: HelpArticle[] = [
  {
    id: 'tasks',
    category: 'productivity',
    title: 'Tasks: list and board',
    summary: 'Assign tasks, set due dates and update progress in the list or board view.',
    keywords: ['task', 'todo', 'board', 'kanban', 'assign', 'due date', 'priority', 'status', 'waiting', 'sla'],
    related: ['dashboard', 'teams', 'automations'],
    blocks: [
      {
        kind: 'p',
        text: 'To arrange a follow-up call, create a task, assign it to a teammate and set a due date. You can also set a priority. The list and board show the same tasks and status updates.',
      },
      { kind: 'h2', id: 'views', text: 'Switch between list and board views' },
      {
        kind: 'list',
        items: [
          '[Tasks](/tasks) is the list view: tabs for All, Mine, Unassigned, and Done, grouped under Overdue, Due today, Coming up, No due date, and Done headings. Within a group, the task due first is at the top, and tasks due on the same day are ordered by priority. A completed task moves to Done, so it is never listed as overdue. Check a task off, or hand an unowned one to yourself with its Unassigned pill.',
          '[Task board](/tasks/board) shows one column per status: To do, In progress, Waiting, Done. Drag a card to another column to change its status, or drag it up and down within a column to set the order you want; the order sticks. Prefer the keyboard? The ‹ › buttons on a card still move it one column and dim at either end of the row. Jump to the board anytime with `g` then `b`.',
          'Select **Open board** or **Open list** in the header to switch views.',
        ],
      },
      {
        kind: 'p',
        text: 'Choose **To do**, **In progress**, **Waiting** or **Done**. If you’re waiting for a reply, add a reason such as “Resident will send proof of address on Friday”. A clock icon marks tasks with a waiting reason. Archive tasks you no longer need on the board.',
      },
      {
        kind: 'p',
        text: 'Open a task to see its subtasks, discussion, attachments and activity. Drag the handle on the left to reorder subtasks. Use **Archive** in the header or open the ⋯ menu to **Rename task**, **Open task board** or **Delete task**. If you came from a filtered list, use the arrows or `J` and `K` to move through those tasks. The breadcrumb returns you to the list.',
      },
      {
        kind: 'p',
        text: 'Click the description, or **Edit description**, to change it. The editor’s toolbar has text styles, headings, lists, indents, right-to-left text, colors, fonts, sizes, alignment, links, images, videos and tables. Press `Ctrl+K` (`⌘K` on a Mac) to add a link. Select **Save description** to keep your changes, or **Cancel** to discard them. If you open another task or page while a description, comment, subtask or attachment you typed is not saved, pplCRM asks before it discards the text, and your browser asks when you close or reload the tab.',
      },
      { kind: 'h2', id: 'accountability', text: 'Assignment, due dates, and SLAs' },
      {
        kind: 'list',
        items: [
          'A due date is a calendar date with no time of day: everyone sees the same date, whatever time zone they are in. The list uses the date on your own computer or phone to decide what is due today and what is overdue. To change or remove it, open the task and click the date; the calendar has a **Remove due date** button.',
          'Click **Unassigned** to take a task. The assignee receives a notification and automatic reminders when the task is due or overdue. Change your notification preferences on your [Profile](/profile).',
          'If your workspace has a service-level agreement (SLA), each open task shows how many working hours remain or how long it’s overdue. The Tasks badge shows the current number of SLA breaches. For a summary, open the [Dashboard](/dashboard). See [The dashboard and SLA health](/help/dashboard).',
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Create a task',
        text: 'Create a task yourself, start one from a conversation in the [Inbox](/inbox) or use [Automations](/help/automations). For example, when a donor gets a major-donor tag, assign a staff member a task to call them.',
      },
    ],
  },
  {
    id: 'files',
    category: 'productivity',
    title: 'Storage & attachments',
    summary: 'Attach files to a record and check how much storage your workspace uses.',
    keywords: ['file', 'upload', 'document', 'attachment', 'storage', 'pdf', 'quota'],
    related: ['grid-basics', 'newsletters'],
    blocks: [
      {
        kind: 'p',
        text: 'Attach files to the record they belong to. For example, if you attached a PDF flyer to a newsletter, open that newsletter to find the file again.',
      },
      { kind: 'h2', id: 'attach', text: 'Attach a file' },
      {
        kind: 'p',
        text: 'Open the record that should carry the file (e.g. a draft or scheduled newsletter) and use its "Attach file" button. Attachments can only be added or removed before the record has sent. The files of one newsletter can have up to 20 MB together.',
      },
      { kind: 'h2', id: 'storage', text: 'Check total usage' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Workspace settings → Storage](/workspace/storage)',
            detail: 'Shows how much of your plan quota is used, and which files are the largest.',
          },
          {
            title: 'Delete a large file',
            detail:
              'Removing it from the Storage tab detaches it from whatever it was attached to and frees the space.',
          },
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Quota affects newsletter sending',
        text: 'If your workspace is at 100% of its storage quota, newsletters still send but skip their attachments. Free up space first if attachments matter for that send. When a file cannot be read for another reason, nobody is emailed without it: the newsletter is paused, and a notice names the file.',
      },
    ],
  },
];
