import { countOf } from '@uxcommon/number-text';
import { deleteTitle } from '@frontend/shared/delete-title';

/** What is asked before an event is deleted. `registrations` is null when their number could not be read. */
export function deleteEventQuestion(
  name: string | null | undefined,
  registrations: number | null,
): { title: string; message: string; variant: 'danger'; confirmText: string } {
  let lost = 'Its registrations are deleted too.';
  if (registrations === 0) lost = 'Nobody has registered for it.';
  else if (registrations !== null) {
    lost = `Its ${countOf(registrations, 'registration')} ${registrations === 1 ? 'is' : 'are'} deleted too.`;
  }
  return {
    title: deleteTitle('event', name),
    message: `${lost} You can’t undo this.`,
    variant: 'danger',
    confirmText: 'Delete',
  };
}
