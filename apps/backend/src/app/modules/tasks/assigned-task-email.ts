import { env } from '../../../env';
import type { IAuthKeyPayload } from '../../../../../../libs/common/src/lib/auth';
import { html, type TrustedHtml } from '../../lib/html-escape';
import { taskEmailDetails } from './task-email-details';

/** What the notice to an assignee says about a task. */
export interface AssignedTask {
  id: string;
  name: string;
  details?: string | null;
}

interface EmailContent {
  subject: string;
  text: string;
  html: TrustedHtml;
}

/** Task names listed in the email about several tasks; the rest are only counted. */
const LISTED_TASKS = 10;

/** The email to somebody who was given one task. */
export function assignedTaskEmail(
  auth: IAuthKeyPayload,
  assignee: { first_name: string | null },
  task: AssignedTask,
): EmailContent {
  const details = taskEmailDetails(task.details);
  const url = `${env.appUrl}/tasks/${task.id}`;
  return {
    subject: `New task assigned: ${task.name}`,
    text: `Hi ${assignee.first_name},\n\n${auth.name} assigned you the task "${task.name}".\n\nDetails:\n${details.text}\n\nView the task: ${url}`,
    html: html`<h2>New task assigned</h2>
      <p>Hi ${assignee.first_name},</p>
      <p>${auth.name} assigned you the task <strong>"${task.name}"</strong>.</p>
      <div class="panel">
        <p><strong>Details:</strong></p>
        <div>${details.html}</div>
      </div>
      <div class="btn-container">
        <a href="${url}" class="btn">View task</a>
      </div>`,
  };
}

/** The email to somebody who was given several tasks at once. */
export function assignedTasksEmail(
  auth: IAuthKeyPayload,
  assignee: { first_name: string | null },
  tasks: AssignedTask[],
): EmailContent {
  const names = tasks.slice(0, LISTED_TASKS).map((task) => task.name);
  const more = tasks.length - names.length;
  const lines = more > 0 ? [...names, `and ${more} more`] : names;
  const url = `${env.appUrl}/tasks`;
  return {
    subject: `${tasks.length} new tasks assigned`,
    text: `Hi ${assignee.first_name},\n\n${auth.name} assigned you ${tasks.length} tasks:\n\n${lines.map((line) => `- ${line}`).join('\n')}\n\nView your tasks: ${url}`,
    html: html`<h2>New tasks assigned</h2>
      <p>Hi ${assignee.first_name},</p>
      <p>${auth.name} assigned you ${tasks.length} tasks:</p>
      <div class="panel">${lines.map((line) => html`<p>${line}</p>`)}</div>
      <div class="btn-container">
        <a href="${url}" class="btn">View your tasks</a>
      </div>`,
  };
}
