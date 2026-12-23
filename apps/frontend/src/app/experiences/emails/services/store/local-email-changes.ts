import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';

/** The values a user changes on an email from the inbox: shown at once, saved in the background. */
const CHANGEABLE_FIELDS = ['assigned_to', 'is_favourite', 'is_read', 'status'] as const;
type ChangeableField = (typeof CHANGEABLE_FIELDS)[number];
export type EmailPatch = Partial<Pick<EmailType, ChangeableField>>;

/** One change on its way to the server. */
export interface LocalChange {
  emailId: string;
  number: number;
  patch: EmailPatch;
}

/** No unanswered change is on screen: the field shows the value the server holds. */
const SAVED_VALUE_SHOWN = 0;

interface FieldState {
  /** Changes of this field that the server has not answered yet. */
  running: number;
  /** The change whose value is on screen, or {@link SAVED_VALUE_SHOWN}. */
  shown: number;
  /** When a change of this field was last saved. */
  savedAt: number;
}

interface EmailState {
  /** What to show for a field when its newest change is refused. */
  saved: EmailPatch;
  fields: Map<ChangeableField, FieldState>;
}

/**
 * Remembers which fields of which emails the user changed, so that
 * - a change the server refuses takes back only its own value, not another change made meanwhile;
 * - a list the server read before a change was saved does not put the old value back.
 *
 * Time is a counter that goes up with every change and every save, not a clock.
 */
export class LocalEmailChanges {
  private readonly emails = new Map<string, EmailState>();
  private time = 0;

  /** Read this before asking the server for a list, and hand it to {@link keepNewer} with the answer. */
  public now(): number {
    return this.time;
  }

  /** Records a change that is about to be shown and sent. `before` is the email as it is on screen. */
  public begin(before: EmailType, patch: EmailPatch): LocalChange {
    const number = ++this.time;
    const email = this.emails.get(before.id) ?? { saved: {}, fields: new Map<ChangeableField, FieldState>() };
    this.emails.set(before.id, email);
    for (const field of fieldsOf(patch)) {
      const state = email.fields.get(field) ?? { running: 0, shown: SAVED_VALUE_SHOWN, savedAt: 0 };
      if (state.running === 0) copyField(before, email.saved, field);
      email.fields.set(field, { ...state, running: state.running + 1, shown: number });
    }
    return { emailId: before.id, number, patch };
  }

  /** Records the server's answer to a change and returns the values to show because of it. */
  public settle(change: LocalChange, accepted: boolean): EmailPatch {
    const show: EmailPatch = {};
    const email = this.emails.get(change.emailId);
    if (!email) return show;
    for (const field of fieldsOf(change.patch)) {
      const state = email.fields.get(field);
      if (!state) continue;
      state.running--;
      if (accepted) {
        copyField(change.patch, email.saved, field);
        state.savedAt = ++this.time;
      } else if (state.shown === change.number) {
        state.shown = SAVED_VALUE_SHOWN;
      }
      if (state.shown === SAVED_VALUE_SHOWN) copyField(email.saved, show, field);
    }
    return show;
  }

  /**
   * The fields of a row in a server list that are older than what is on screen, with the values to
   * keep. A field is older when its change is unanswered, or was saved after the list was requested.
   */
  public keepNewer(onScreen: EmailType, requestedAt: number): EmailPatch {
    const keep: EmailPatch = {};
    const email = this.emails.get(onScreen.id);
    if (!email) return keep;
    for (const [field, state] of email.fields) {
      if (state.running > 0 || state.savedAt > requestedAt) copyField(onScreen, keep, field);
      else email.fields.delete(field);
    }
    if (email.fields.size === 0) this.emails.delete(onScreen.id);
    return keep;
  }
}

function fieldsOf(patch: EmailPatch): ChangeableField[] {
  return CHANGEABLE_FIELDS.filter((field) => field in patch);
}

function copyField<K extends ChangeableField>(from: EmailPatch, to: EmailPatch, field: K): void {
  to[field] = from[field];
}
