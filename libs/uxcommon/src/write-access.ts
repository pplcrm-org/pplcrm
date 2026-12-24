import {
  Directive,
  InjectionToken,
  type Signal,
  TemplateRef,
  ViewContainerRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';

/**
 * Whether the signed-in user may change the workspace's records. The CRM provides it from its sign-in
 * service (`AuthService.canWrite`): false for a Viewer. Every other app keeps the default.
 *
 * It decides what is shown. The server decides what is allowed.
 */
export const CAN_WRITE = new InjectionToken<Signal<boolean>>('CAN_WRITE', {
  providedIn: 'root',
  factory: () => signal(true).asReadonly(),
});

/**
 * Leaves an element out of the page for a user who may not change records, because the server would
 * only refuse the click: `<button *pcCanWrite (click)="rename()">`.
 */
@Directive({ selector: '[pcCanWrite]' })
export class CanWriteDirective {
  constructor() {
    showWhile(inject(CAN_WRITE));
  }
}

/**
 * The opposite: an element only for a user who may not change records, such as the plain "No notes yet."
 * in the place of a button that adds one.
 */
@Directive({ selector: '[pcReadOnly]' })
export class ReadOnlyDirective {
  constructor() {
    const canWrite = inject(CAN_WRITE);
    showWhile(() => !canWrite());
  }
}

/** Keeps the element a structural directive sits on in the page only while `shown` is true. */
function showWhile(shown: () => boolean): void {
  const container = inject(ViewContainerRef);
  const template = inject<TemplateRef<unknown>>(TemplateRef);
  effect(() => {
    const show = shown();
    untracked(() => {
      container.clear();
      if (show) container.createEmbeddedView(template);
    });
  });
}

/**
 * Turns every field and button inside a `<fieldset pcWriteFields>` off for a user who may not change
 * records. For fields that also show the current value, such as a status select.
 */
@Directive({ selector: 'fieldset[pcWriteFields]', host: { '[disabled]': '!canWrite()' } })
export class WriteFieldsDirective {
  protected readonly canWrite = inject(CAN_WRITE);
}
