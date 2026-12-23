import type { ConfirmDialogService } from '../../../services/shared-dialog.service';

/** Shown when a step or a dialog cannot close yet, because the editor in it is uploading an image. */
export const IMAGE_UPLOADING_MESSAGE =
  'An image is still uploading. Wait until it has finished, or delete the image block.';

/** Asks before a page is left while an image uploads: the finished image would have nowhere to go. */
export function confirmLeaveDuringUpload(dialogs: ConfirmDialogService): Promise<boolean> {
  return dialogs.confirm({
    title: 'Leave while an image is uploading?',
    message: 'The image has not finished uploading. If you leave now, it will not be in the email.',
    variant: 'warning',
    confirmText: 'Leave without the image',
    cancelText: 'Stay and wait',
    emphasizeCancel: true,
  });
}
