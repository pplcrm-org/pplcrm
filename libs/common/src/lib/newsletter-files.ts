/**
 * How many bytes the files attached to one newsletter may have together. SendGrid documents a limit of
 * 30 MB for a whole message, and a file grows by more than a third in it, because it is written as text.
 * The rest is room for the newsletter itself.
 */
export const MAX_NEWSLETTER_FILES_BYTES = 20 * 1024 * 1024;

const BYTES_PER_MB = 1024 * 1024;

/** `size_bytes` can come from the database as text. */
interface AttachedFile {
  filename: string;
  size_bytes: number | string | null;
}

/** Whether the files are too large to be sent with one newsletter. */
export function newsletterFilesTooLarge(files: readonly AttachedFile[]): boolean {
  return files.reduce((total, file) => total + Number(file.size_bytes ?? 0), 0) > MAX_NEWSLETTER_FILES_BYTES;
}

/** What is wrong when the files are too large, with the name and size of each. The caller adds what to do. */
export function newsletterFilesTooLargeMessage(files: readonly AttachedFile[]): string {
  const listed = files.map((file) => `"${file.filename}" (${megabytes(Number(file.size_bytes ?? 0))} MB)`).join(', ');
  return `The files of one newsletter can have up to ${megabytes(MAX_NEWSLETTER_FILES_BYTES)} MB together. These have more: ${listed}.`;
}

/** Rounded up, so that a file just over a whole number is not shown as that number. */
function megabytes(bytes: number): number {
  return Math.ceil((bytes / BYTES_PER_MB) * 10) / 10;
}
