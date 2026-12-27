import { Component, booleanAttribute, computed, input, output } from '@angular/core';
import { Icon } from '@icons/icon';

/** Terminal states a step can end in besides simply being done. */
export type StepperStepState = 'done' | 'skipped' | 'deferred';

export interface StepperStep {
  id: string;
  label: string;
  /** Secondary line under the label — evidence or status ("1,842 imported", "DNS pending"). */
  note?: string;
  /**
   * Not yet reachable. Locked steps render muted and are not clickable, and they say why: a
   * greyed control with no reason is the confidence-killer §2 exists to prevent.
   */
  locked?: boolean;
  /** State-aware reason for the lock, e.g. "Choose a plan first". Shown as a tooltip. */
  lockedReason?: string;
  /**
   * Explicit terminal state. Left unset, a step before the current one counts as done — which is
   * right for a linear flow but wrong for one where steps can be skipped or deferred, so those
   * cases set it and the marker changes with them.
   */
  state?: StepperStepState;
}

/**
 * The one stepper. Horizontal numbered steps for an inline flow (a composer, an import), vertical rail for
 * a full-page one (the go-live wizard).
 *
 * This exists because the pattern had been hand-rolled four times — the forms new-form stepper,
 * the list builder, the newsletter composer and the CSV import wizard — two of which had grown
 * their own independent `canReachStep()`. Reachability is expressed per step here rather than
 * through a callback so the host keeps owning the rules while the rendering stays in one place.
 */
@Component({
  selector: 'pc-stepper',
  imports: [Icon],
  template: `
    @if (orientation() === 'vertical') {
      <ol class="flex flex-col gap-0.5">
        @for (step of steps(); track step.id; let i = $index) {
          <li>
            <button
              type="button"
              class="flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors"
              [class]="rowClass(step)"
              [disabled]="!!step.locked"
              [attr.title]="tooltip(step)"
              [attr.aria-current]="step.id === currentId() ? 'step' : null"
              (click)="select(step)"
            >
              <span
                class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                [class]="dotClass(step)"
              >
                @if (resolvedState(step) === 'deferred') {
                  <pc-icon name="exclamation-triangle" [size]="3"></pc-icon>
                } @else {
                  <span class="text-2xs font-semibold tabular-nums">{{
                    resolvedState(step) === 'done' ? '✓' : i + 1
                  }}</span>
                }
              </span>
              <span class="min-w-0 break-words">
                <span class="block text-xs leading-snug" [class]="labelClass(step)">{{ step.label }}</span>
                @if (step.note) {
                  <span class="mt-px block text-2xs text-base-content/70">{{ step.note }}</span>
                }
              </span>
            </button>
          </li>
        }
      </ol>
    } @else {
      <ol class="flex items-center" [class]="oneLine() ? 'gap-1' : 'flex-wrap gap-x-3 gap-y-2'">
        @for (step of steps(); track step.id; let i = $index) {
          <li class="flex items-center" [class]="oneLine() ? (i > 0 ? 'min-w-0 flex-auto gap-1' : 'gap-1') : 'gap-3'">
            @if (i > 0) {
              <span class="h-px bg-base-300" [class]="oneLine() ? 'flex-1' : 'w-6'" aria-hidden="true"></span>
            }
            <button
              type="button"
              class="flex items-center rounded-md py-1 text-xs transition-colors"
              [class.gap-2]="!oneLine()"
              [class.gap-1]="oneLine()"
              [class]="pillClass(step)"
              [disabled]="!!step.locked"
              [attr.title]="tooltip(step)"
              [attr.aria-current]="step.id === currentId() ? 'step' : null"
              (click)="select(step)"
            >
              <span
                class="flex h-5 w-5 items-center justify-center rounded-full text-2xs font-semibold tabular-nums"
                [class]="dotClass(step)"
              >
                {{ resolvedState(step) === 'done' ? '✓' : i + 1 }}
              </span>
              <!-- On the narrowest phones one line has room for the name of the current step only. -->
              <span [class.max-[22rem]:sr-only]="oneLine() && step.id !== currentId()">{{ step.label }}</span>
            </button>
          </li>
        }
      </ol>
    }
  `,
})
export class Stepper {
  public readonly steps = input.required<readonly StepperStep[]>();
  public readonly currentId = input.required<string>();
  public readonly orientation = input<'horizontal' | 'vertical'>('horizontal');
  /** Keeps a short horizontal flow on one line across the whole width of a narrow card, such as sign-up. */
  public readonly oneLine = input(false, { transform: booleanAttribute });

  /** Emits the step id when a reachable step is clicked. Locked steps never emit. */
  public readonly stepSelected = output<string>();

  private readonly currentIndex = computed(() => this.steps().findIndex((s) => s.id === this.currentId()));

  protected select(step: StepperStep): void {
    if (step.locked) return;
    this.stepSelected.emit(step.id);
  }

  /** The lock reason is the whole point of showing a disabled control at all. */
  protected tooltip(step: StepperStep): string | null {
    return step.locked ? (step.lockedReason ?? null) : null;
  }

  protected resolvedState(step: StepperStep): StepperStepState | 'current' | 'todo' {
    if (step.id === this.currentId()) return 'current';
    if (step.state) return step.state;
    const index = this.steps().indexOf(step);
    return index >= 0 && this.currentIndex() >= 0 && index < this.currentIndex() ? 'done' : 'todo';
  }

  protected labelClass(step: StepperStep): string {
    switch (this.resolvedState(step)) {
      case 'current':
        return 'font-semibold text-primary';
      case 'skipped':
        return 'text-muted';
      case 'todo':
        return 'text-muted';
      default:
        return 'text-base-content/80';
    }
  }

  protected rowClass(step: StepperStep): string {
    if (step.id === this.currentId()) return 'bg-primary/10';
    return step.locked ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-base-200/60';
  }

  protected pillClass(step: StepperStep): string {
    if (step.id === this.currentId()) return 'font-semibold text-base-content';
    if (step.locked) return 'cursor-not-allowed text-muted';
    return 'cursor-pointer font-medium text-base-content/80 hover:text-primary';
  }

  protected dotClass(step: StepperStep): string {
    if (step.id === this.currentId()) return 'bg-primary text-primary-content';
    const state = this.resolvedState(step);
    if (state === 'done') return 'bg-primary/15 text-primary';
    if (state === 'deferred') return 'bg-warning/15 text-warning';
    return 'bg-base-200 text-base-content/70';
  }
}
