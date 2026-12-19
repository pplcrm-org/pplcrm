import { Service, signal } from '@angular/core';
import type { ReauthProofType, ReauthPurpose } from '../../../../../../libs/common/src';

export interface ReauthPrompt {
  purpose: ReauthPurpose;
  title: string;
  message: string;
  /** What the main button does, e.g. "Add passkey". */
  confirmText: string;
}

/** The prompt on screen and the ways it can end. */
export interface ReauthRequest extends ReauthPrompt {
  /** Make the change with this proof. Rejects, and leaves the dialog open, when the change fails. */
  attempt: (proof: ReauthProofType) => Promise<void>;
  cancel: () => void;
  fail: (error: unknown) => void;
}

/**
 * Asks a signed-in person for their password or a passkey, then makes one change with that proof.
 * Shown by `<pc-reauth-dialog>`, hosted once in the app root.
 *
 * The server checks the proof in the same request as the change, so `action` has to pass the proof on
 * and call the server with `skipErrorHandler`: the dialog shows a refused proof itself and asks again.
 */
@Service()
export class ReauthService {
  private readonly _request = signal<ReauthRequest | null>(null);
  public readonly request = this._request.asReadonly();

  /** Resolves with the result of `action`, or null when the person closed the dialog instead. */
  public confirm<T>(prompt: ReauthPrompt, action: (proof: ReauthProofType) => Promise<T>): Promise<T | null> {
    this._request()?.cancel();
    return new Promise<T | null>((resolve, reject) => {
      const close = () => {
        if (this._request() === request) this._request.set(null);
      };
      const request: ReauthRequest = {
        ...prompt,
        attempt: async (proof) => {
          const value = await action(proof);
          close();
          resolve(value);
        },
        cancel: () => {
          close();
          resolve(null);
        },
        fail: (error) => {
          close();
          reject(error);
        },
      };
      this._request.set(request);
    });
  }

  /** The prompt for adding a passkey, offered in Settings and after a password sign-in. */
  public confirmAddPasskey<T>(action: (proof: ReauthProofType) => Promise<T>): Promise<T | null> {
    return this.confirm(
      {
        purpose: 'add-passkey',
        title: 'Confirm it’s you',
        message: 'You are adding a passkey, which can sign in to your account without your password.',
        confirmText: 'Add passkey',
      },
      action,
    );
  }

  /** The prompt for changing your own sign-in email, which two pages offer. */
  public confirmEmailChange<T>(nextEmail: string, action: (proof: ReauthProofType) => Promise<T>): Promise<T | null> {
    return this.confirm(
      {
        purpose: 'change-email',
        title: 'Confirm it’s you',
        message: `You are changing your sign-in email to ${nextEmail}. You can’t make changes in the workspace until you open the link we send there.`,
        confirmText: 'Change email',
      },
      action,
    );
  }
}
