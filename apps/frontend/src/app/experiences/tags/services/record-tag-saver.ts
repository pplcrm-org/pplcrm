import { inject, type WritableSignal } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { getUserErrorMessage } from '@frontend/services/api/user-message';

type TagKind = 'tag' | 'issue';

/** The part of the people and households services this needs. */
interface TaggableService {
  attachTag(id: string, name: string, type: TagKind): Promise<unknown>;
  detachTag(id: string, name: string, type: TagKind): Promise<unknown>;
  triggerRefresh(): void;
}

interface TaggedRecord {
  readonly service: TaggableService;
  /** The record on screen, or null while there is none to change. */
  readonly recordId: () => string | null;
  readonly tags: WritableSignal<string[]>;
  readonly issues: WritableSignal<string[]>;
}

/** Both answer whether the change was stored. */
export interface RecordTagSaver {
  add(type: TagKind, name: string): Promise<boolean>;
  remove(type: TagKind, name: string): Promise<boolean>;
}

/**
 * Stores each tag and issue that `<pc-tags>` adds or removes on a record. The chip changes before the
 * server answers, so a refused change is taken back and the user is told. Call it in an injection context.
 */
export function injectRecordTagSaver(record: TaggedRecord): RecordTagSaver {
  const alerts = inject(AlertService);
  const tagOptions = inject(TagOptionsService);
  const names = (type: TagKind): WritableSignal<string[]> => (type === 'tag' ? record.tags : record.issues);

  const store = async (change: 'attachTag' | 'detachTag', type: TagKind, name: string): Promise<boolean> => {
    const id = record.recordId();
    if (!id) return false;
    try {
      await record.service[change](id, name, type);
    } catch (err) {
      console.error(`${change} failed for ${type}:`, err);
      // Another record can be on screen by now, with chips of its own.
      if (record.recordId() === id) {
        const others = names(type)().filter((other) => other !== name);
        names(type).set(change === 'attachTag' ? others : [...others, name]);
      }
      const verb = change === 'attachTag' ? 'add' : 'remove';
      alerts.showError(getUserErrorMessage(err, `Could not ${verb} the ${type} "${name}". Please try again.`));
      return false;
    }
    record.service.triggerRefresh();
    await tagOptions.invalidate(type);
    return true;
  };

  return {
    add: (type, name) => store('attachTag', type, name),
    remove: (type, name) => store('detachTag', type, name),
  };
}
