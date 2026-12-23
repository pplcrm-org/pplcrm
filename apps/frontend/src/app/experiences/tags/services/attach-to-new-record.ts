import type { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';

/** The part of the people and households services this needs. */
interface TaggableService {
  attachTag(id: string, name: string, type: 'tag' | 'issue'): Promise<unknown>;
}

/**
 * Attach the tags and issues typed on a "new" form, now that its record has an id. One at a time.
 *
 * Never throws: the record itself is already saved. Answers what could not be attached, in words for
 * the user, e.g. `the tag "donor", the issue "housing"`; null when everything was.
 */
export async function attachToNewRecord(
  service: TaggableService,
  tagOptions: TagOptionsService,
  id: string,
  names: { tags: readonly string[]; issues: readonly string[] },
): Promise<string | null> {
  const failed: string[] = [];
  for (const [type, list] of [
    ['tag', names.tags],
    ['issue', names.issues],
  ] as const) {
    for (const name of list) {
      try {
        await service.attachTag(id, name, type);
      } catch (err) {
        console.error(`Failed to attach ${type}:`, err);
        failed.push(`the ${type} "${name}"`);
      }
    }
    if (list.length > 0) await tagOptions.invalidate(type);
  }
  return failed.length > 0 ? failed.join(', ') : null;
}
