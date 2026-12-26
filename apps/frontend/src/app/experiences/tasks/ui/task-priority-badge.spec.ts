import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TaskPriorityBadge } from './task-priority-badge';

describe('TaskPriorityBadge', () => {
  it.each([
    ['urgent', 'Urgent'],
    ['low', 'Low'],
    // The task page's own menu shows Medium for a task with no stored priority.
    [null, 'Medium'],
  ])('names the priority %s as %s', (priority, label) => {
    const fixture = TestBed.createComponent(TaskPriorityBadge);
    fixture.componentRef.setInput('priority', priority);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent?.trim()).toBe(label);
  });
});
