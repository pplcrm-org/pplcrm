import { AddTaskLinkObj, TaskSummaryCountsObj } from './tasks.schema';

describe('AddTaskLinkObj', () => {
  const link = { task_id: '1', filename: 'Agenda', url: 'https://example.com/agenda' };

  it('accepts a named http or https address', () => {
    expect(AddTaskLinkObj.safeParse(link).success).toBe(true);
    expect(AddTaskLinkObj.safeParse({ ...link, url: 'http://example.com' }).success).toBe(true);
  });

  it.each(['', 'agenda', 'example.com/agenda', 'javascript:alert(1)', 'ftp://example.com/a'])(
    'refuses the address "%s"',
    (url) => {
      expect(AddTaskLinkObj.safeParse({ ...link, url }).success).toBe(false);
    },
  );

  it('refuses a link without an address or a name', () => {
    expect(AddTaskLinkObj.safeParse({ task_id: '1', filename: 'Agenda' }).success).toBe(false);
    expect(AddTaskLinkObj.safeParse({ ...link, filename: '  ' }).success).toBe(false);
  });
});

describe('TaskSummaryCountsObj', () => {
  it('takes the calendar date of the user, or nothing', () => {
    expect(TaskSummaryCountsObj.safeParse(undefined).success).toBe(true);
    expect(TaskSummaryCountsObj.safeParse({ today: '2026-12-26' }).success).toBe(true);
    expect(TaskSummaryCountsObj.safeParse({ today: '26/12/2026' }).success).toBe(false);
  });
});
