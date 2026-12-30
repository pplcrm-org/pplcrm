import type { BaseDialogOptions } from '@uxcommon/components/confirm-dialog.service';

/** The question before a draft is deleted, the same on every page that offers it. */
export function deleteDraftDialog(name: string): BaseDialogOptions {
  return {
    title: `Delete the draft "${name}"?`,
    message: 'Its text, design, audience and attached files are deleted for good. You can’t undo this.',
    variant: 'danger',
    confirmText: 'Delete draft',
    cancelText: 'Keep draft',
  };
}

export const DELETE_DRAFT_FAILED = 'We couldn’t delete the draft. Try again.';
