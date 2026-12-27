import type { HelpArticle } from '../help-types';

export const PRODUCTIVITY_ARTICLES: HelpArticle[] = [
  {
    id: 'tasks',
    category: 'productivity',
    title: 'Tasks: list and board',
    summary: 'Assign tasks, set due dates and update progress in the list or board view.',
    keywords: [
      'task',
      'todo',
      'board',
      'kanban',
      'assign',
      'due date',
      'priority',
      'status',
      'waiting',
      'sla',
      'search tasks',
      'filter tasks',
      'bulk',
      'reschedule',
      'follow-up',
    ],
    related: ['dashboard', 'person-profile', 'teams', 'automations'],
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
          'Select **List** or **Board** at the top of either page to switch. The filters stay, and **New task** and **Import** are on both.',
        ],
      },
      { kind: 'h2', id: 'find', text: 'Find tasks and change several at once' },
      {
        kind: 'list',
        items: [
          'Type in **Search tasks** to find a task by its name, description, assignee, team or the person it is about. Choose an assignee, **Unassigned** or a priority to narrow the tasks further. The list and the board share these filters, and they stay when you open a task and return. **Clear filters** shows every task again.',
          'The filters are part of the page’s address, so you can copy the address to share the same view with a teammate.',
          'While filters are on, you can drag a card to another column of the board, but not up or down within its column. Clear the filters to change the order.',
          'In the list, tick several tasks, or tick the box beside a heading to select the whole group. A bar appears where you can mark them as done, assign them to someone, or set or remove their due date. Only the ticked tasks on screen are changed. The new assignee receives one notification and one email, however many tasks you assign.',
        ],
      },
      { kind: 'h2', id: 'about-a-person', text: 'Link a task to a person' },
      {
        kind: 'p',
        text: 'Open a person’s profile and select **New task**. The form suggests a name, assigns the task to you and links it to this person. For the due date, select **Today**, **Tomorrow** or **Next week**, or pick any other date. Change what you need and select **Create task**. The same form opens from **New task** on the Tasks page, where you can search for the person under **Person** or leave it empty. The task is listed on the **Tasks** tab of the profile, and the person’s name appears on the task in the list and on the board.',
      },
      {
        kind: 'p',
        text: 'When you create a task from an email, the same form opens and the description starts with a link to the email, its sender, date and subject. You can change this text before you create the task. If the sender is one of your contacts, they are filled in under **Person**. Select **Remove** if the task isn’t about them. To unlink a person later, open the task and select **Remove link**.',
      },
      { kind: 'h2', id: 'progress', text: 'Work on a task' },
      {
        kind: 'p',
        text: 'Choose **To do**, **In progress**, **Waiting** or **Done**. If you’re waiting for a reply, add a reason such as “Resident will send proof of address on Friday”. A clock icon marks tasks with a waiting reason. Archive tasks you no longer need on the board.',
      },
      {
        kind: 'p',
        text: 'Open a task to see its subtasks, discussion, links and activity. To keep a document or web page with a task, go to **Links**, enter its address and select **Add link**. The address must start with http:// or https://. A name is optional. To reorder subtasks, drag the handle on the left or use the **Move up** and **Move down** buttons. Use **Archive** in the header or open the ⋯ menu to **Rename task**, **Open task board** or **Delete task**. If you came from a filtered list, use the arrows or `J` and `K` to move through those tasks. The breadcrumb returns you to the list.',
      },
      {
        kind: 'p',
        text: 'Click the description, or **Edit description**, to change it. The editor’s toolbar has text styles, headings, lists, indents, right-to-left text, colors, fonts, sizes, alignment, links, images, videos and tables. Press `Ctrl+K` (`⌘K` on a Mac) to add a link. Select **Save description** to keep your changes, or **Cancel** to discard them. If you open another task or page while a description, comment, subtask or link you typed is not saved, pplCRM asks before it discards the text, and your browser asks when you close or reload the tab.',
      },
      { kind: 'h2', id: 'accountability', text: 'Assignment, due dates and targets' },
      {
        kind: 'list',
        items: [
          'A due date is a calendar date with no time of day: everyone sees the same date, whatever time zone they are in. The list uses the date on your own computer or phone to decide what is due today and what is overdue. A task past its due date is shown in red in the list, on the board and on the dashboard. To change or remove it, open the task and click the date; the calendar has a **Remove due date** button.',
          'Click **Unassigned** to take a task. The assignee receives a notification and automatic reminders when the task is due or overdue. Change your notification preferences on your [Profile](/profile).',
          'The resolution target is separate from the due date: it counts working hours from when the task was created. An open task shows the time left, such as “8h left of the 24h target”, or the time past it, such as “3h past the 24h target”. The list shows this only when the target is near or past. The line under the Tasks heading counts overdue tasks and tasks past the target separately. The number beside Tasks in the sidebar counts the open tasks past that target. For a summary and a list of your own tasks, open the [Dashboard](/dashboard). See [The dashboard and response targets](/help/dashboard).',
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Create a task',
        text: 'Create a task yourself, start one from a person’s profile or an email in the [Inbox](/inbox), or use [Automations](/help/automations). For example, when a donor gets a major-donor tag, assign a staff member a task to call them.',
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
