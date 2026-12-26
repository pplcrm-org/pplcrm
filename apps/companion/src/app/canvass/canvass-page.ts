import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input } from '@angular/core';

import { Notice } from '@uxcommon/components/notice/notice';
import { Icon } from '@icons/icon';

import { CompanionGate } from '../gate/companion-gate';
import { noSignalText } from '../offline/offline-text';
import { CanvassBuilding } from './canvass-building';
import { CanvassHeldResults } from './canvass-held-results';
import { CanvassHousehold } from './canvass-household';
import { CanvassLanding } from './canvass-landing';
import { CanvassList } from './canvass-list';
import { CanvassMap } from './canvass-map';
import { CanvassMe } from './canvass-me';
import { CanvassStore } from './canvass-store';
import { CanvassSurvey } from './canvass-survey';
import { CanvassTurfPicker } from './canvass-turf-picker';
import { DeliveryHousehold } from './delivery-household';
import { DriveList } from './drive-list';
import { GotvHousehold } from './gotv-household';

import type { PcIconNameType } from '@icons/icons.index';

type TabId = 'list' | 'map' | 'me';

/**
 * Canvass companion shell (spec §3). Sits behind the verify+approve gate;
 * everything inside is client-side view state in the store — only the token
 * is routable. The tab bar hides inside the household and survey views to
 * keep the doorstep flow linear (list → household → survey → back).
 */
@Component({
  selector: 'pc-canvass-page',
  providers: [CanvassStore],
  imports: [
    Notice,
    CompanionGate,
    CanvassBuilding,
    CanvassHeldResults,
    CanvassHousehold,
    CanvassLanding,
    CanvassList,
    CanvassMap,
    CanvassMe,
    CanvassSurvey,
    CanvassTurfPicker,
    DeliveryHousehold,
    DriveList,
    GotvHousehold,
    Icon,
    NgTemplateOutlet,
  ],
  template: `
    <!-- For the screens without tabs: a closed turf must not hide the results recorded on it. -->
    <ng-template #unsent>
      @if (store.queue().length > 0 && (store.online() || store.view().kind === 'picker')) {
        <p class="text-sm text-base-content/70" role="status">
          {{ store.queue().length }} {{ store.queue().length === 1 ? 'result is' : 'results are' }} waiting to be sent.
        </p>
      }
      @if (store.blocked().length > 0) {
        <pc-canvass-held-results class="w-full" [heading]="heldHeading()"></pc-canvass-held-results>
      }
    </ng-template>
    <pc-companion-gate
      [kind]="token() ? 'turf' : 'session'"
      [token]="token() ?? null"
      [waiting]="storedResults"
      [openOffline]="openOffline"
      (ready)="onReady()"
    >
      @if (store.shiftEnded()) {
        <div class="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 p-6 text-center">
          <h1 class="text-lg font-semibold">Shift ended</h1>
          <p class="text-base-content/70">This phone is signed out, and the names and addresses are deleted from it.</p>
          @if (store.unsyncedCount() > 0) {
            <pc-notice tone="warning" role="status" class="text-left">
              <p class="text-sm">
                {{ store.unsyncedCount() }} {{ store.unsyncedCount() === 1 ? 'result has' : 'results have' }} not
                reached pplCRM. To send {{ store.unsyncedCount() === 1 ? 'it' : 'them' }}, sign in here again.
              </p>
            </pc-notice>
          }
          <button type="button" class="btn btn-outline btn-primary" (click)="reloadPage()">Sign in again</button>
        </div>
      } @else if (store.openElsewhere()) {
        <div class="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 p-6 text-center">
          <h1 class="text-lg font-semibold">Open in another tab</h1>
          <p class="text-base-content/70">Use one tab at a time. Go to the other tab, or continue here.</p>
          <button type="button" class="btn btn-primary" (click)="reloadPage()">Continue here</button>
        </div>
      }
      <!-- Outside the payload guard on purpose: the picker is how a volunteer recovers
           when the turf they arrived on is gone, so it must render with no turf loaded. -->
      @else if (store.view().kind === 'picker') {
        <div class="mx-auto flex min-h-screen w-full max-w-md flex-col">
          <pc-canvass-turf-picker></pc-canvass-turf-picker>
          <div class="flex flex-col gap-3 px-4 pb-4">
            <ng-container [ngTemplateOutlet]="unsent"></ng-container>
          </div>
        </div>
      } @else if (store.loadError() && !store.payload()) {
        <div class="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 p-6 text-center">
          <pc-icon name="exclamation-triangle" [size]="8" class="text-warning"></pc-icon>
          <h1 class="text-lg font-semibold">We couldn’t load your assignment</h1>
          <p class="text-base-content/70">{{ store.loadError() }}</p>
          @if (!store.online()) {
            <p class="font-medium" role="status">{{ noSignal() }}</p>
          }
          <button type="button" class="btn btn-primary" (click)="retry()">Try again</button>
          <!-- A turf can be handed to someone else mid-shift. Ending at a dead end would
               be the wrong answer when they may well be on other turfs. -->
          <button type="button" class="btn btn-outline btn-primary" (click)="openPicker()">
            Choose another assignment
          </button>
          <ng-container [ngTemplateOutlet]="unsent"></ng-container>
        </div>
      } @else if (!store.payload()) {
        <div class="flex min-h-screen items-center justify-center">
          <span class="loading loading-spinner loading-md opacity-40" aria-label="Loading your assignment"></span>
        </div>
      } @else {
        <div class="mx-auto flex min-h-screen w-full max-w-md flex-col" [class.pc-tab-page]="tabsVisible()">
          <!-- One sticky strip for every "your results are not in pplCRM yet" state. The
               held-results bar is deliberately outside the Me tab: a volunteer who never
               opens that tab used to get no sign at all that their queue had stopped. -->
          <div class="sticky top-0 z-20">
            @if (store.locationSharing()) {
              <div
                class="flex items-center justify-center gap-2 bg-info px-4 py-1.5 text-center text-xs font-medium text-info-content"
                role="status"
              >
                <span class="inline-block h-2 w-2 animate-pulse rounded-full bg-info-content" aria-hidden="true"></span>
                Sharing your location with the campaign
              </div>
            }
            @if (!store.online()) {
              <div class="bg-warning px-4 py-2 text-center text-xs text-warning-content" role="status">
                <p class="font-medium">{{ noSignal() }}</p>
                @if (!store.resultsNotSaved() && !store.workOffline()) {
                  <p>Keep working. Your results are sent when the signal returns.</p>
                }
              </div>
            }
            @if (store.resultsNotSaved() && store.unsyncedCount() > 0) {
              <p class="bg-error px-4 py-2 text-center text-xs font-medium text-error-content" role="alert">
                This phone can’t store your results. Keep this page open until they are sent.
              </p>
            } @else if (store.turfNotSaved()) {
              <p class="bg-warning px-4 py-2 text-center text-xs text-warning-content" role="status">
                This phone can’t store your list. Keep this page open. With no signal, it won’t open again.
              </p>
            }
            @if (store.blocked().length > 0) {
              <button
                type="button"
                class="flex w-full items-center justify-between gap-2 bg-error px-4 py-2 text-left text-xs font-medium text-error-content"
                (click)="openTab('me')"
              >
                <span>
                  We couldn’t sync {{ store.blocked().length }}
                  {{ store.blocked().length === 1 ? 'result' : 'results' }}
                </span>
                <span class="underline">Review</span>
              </button>
            } @else if (store.syncStatus() === 'error') {
              <button
                type="button"
                class="flex w-full items-center justify-between gap-2 bg-warning px-4 py-2 text-left text-xs font-medium text-warning-content"
                (click)="openTab('me')"
              >
                <span>We couldn’t sync your results</span>
                <span class="underline">Review</span>
              </button>
            }
          </div>
          @switch (store.view().kind) {
            @case ('landing') {
              <pc-canvass-landing></pc-canvass-landing>
            }
            @case ('list') {
              <!-- The list view follows the turf's travel: a drive outing gets the flat
                   ordered stop list with navigation, a walk the street-grouped list. -->
              @if (store.travel() === 'drive') {
                <pc-drive-list></pc-drive-list>
              } @else {
                <pc-canvass-list></pc-canvass-list>
              }
            }
            @case ('map') {
              <pc-canvass-map></pc-canvass-map>
            }
            @case ('me') {
              <pc-canvass-me></pc-canvass-me>
            }
            @case ('building') {
              <pc-canvass-building></pc-canvass-building>
            }
            @case ('household') {
              <!-- The door screen follows the turf's mode: a GOTV outing gets the
                   two-tap reminder screen, a delivery outing the drop-off screen,
                   everything else the full canvass door. -->
              @if (store.mode() === 'gotv') {
                <pc-gotv-household></pc-gotv-household>
              } @else if (store.mode() === 'delivery') {
                <pc-delivery-household></pc-delivery-household>
              } @else {
                <pc-canvass-household></pc-canvass-household>
              }
            }
            @case ('survey') {
              <pc-canvass-survey></pc-canvass-survey>
            }
          }
          @if (tabsVisible()) {
            <p class="mt-auto px-4 pb-3 pt-4 text-center text-xs text-base-content/40">Powered by pplCRM</p>
          }
        </div>

        @if (tabsVisible()) {
          <nav
            class="pc-bottom-bar fixed inset-x-0 bottom-0 z-30 border-t border-base-300 bg-base-100"
            aria-label="Sections"
          >
            <div class="mx-auto grid max-w-md grid-cols-3">
              @for (tab of tabs(); track tab.id) {
                <button
                  type="button"
                  class="flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-medium"
                  [class.text-primary]="activeTab() === tab.id"
                  [class.text-base-content]="activeTab() !== tab.id"
                  [class.opacity-60]="activeTab() !== tab.id"
                  [attr.aria-current]="activeTab() === tab.id ? 'page' : null"
                  (click)="openTab(tab.id)"
                >
                  <pc-icon [name]="tab.icon" [size]="5"></pc-icon>
                  {{ tab.label }}
                </button>
              }
            </div>
          </nav>
        }
      }
    </pc-companion-gate>
  `,
})
export class CanvassPage {
  /**
   * Route param from /t/:token. Absent on /canvass, where the device session identifies
   * the volunteer instead — the door a QR joiner comes through, since their turf link is
   * hashed and can never be handed back to them.
   */
  public readonly token = input<string | undefined>(undefined);
  /**
   * Query param on /canvass?turf=… — the turf a join link named, carried across the
   * /j/:code handoff so a turf-scoped code opens its turf instead of the picker.
   */
  public readonly turf = input<string | undefined>(undefined);

  protected readonly store = inject(CanvassStore);
  /** Read once, for the screens before a turf opens. After that the store has the live count. */
  protected readonly storedResults = this.store.storedResultCount();
  protected readonly heldHeading = computed(() => {
    const held = this.store.blocked().length;
    return held === 1
      ? 'We couldn’t sync 1 result. It is still on this phone.'
      : `We couldn’t sync ${held} results. They are still on this phone.`;
  });
  protected readonly noSignal = computed(() => noSignalText(this.store.queue().length));
  protected readonly openOffline = (): boolean => this.store.canOpenOffline(this.token() ?? null, this.turf() ?? null);

  protected readonly tabs = computed<{ id: TabId; label: string; icon: PcIconNameType }[]>(() => [
    { id: 'list', label: this.store.words().area === 'turf' ? 'Turf' : 'List', icon: 'queue-list' },
    { id: 'map', label: 'Map', icon: 'map' },
    { id: 'me', label: 'Me', icon: 'user-circle' },
  ]);

  protected readonly activeTab = computed<TabId | null>(() => {
    const kind = this.store.view().kind;
    return kind === 'list' || kind === 'map' || kind === 'me' ? kind : null;
  });
  /** Hidden inside household + survey (linear doorstep flow) and on the landing cover. */
  protected readonly tabsVisible = computed(() => this.activeTab() !== null);

  constructor() {
    // A dead session (revoked/expired) sends the volunteer back through the gate.
    effect(() => {
      if (this.store.sessionExpired()) window.location.reload();
    });
  }

  protected onReady(): void {
    void this.open();
  }

  protected openPicker(): void {
    this.store.loadError.set(null);
    this.store.view.set({ kind: 'picker' });
  }

  protected openTab(tab: TabId): void {
    this.store.view.set({ kind: tab });
  }

  /** Reading everything again from storage and the server is the one way to be sure it agrees. */
  protected reloadPage(): void {
    window.location.reload();
  }

  protected retry(): void {
    void this.open();
  }

  /** Link-first when there is a link, session-first otherwise. */
  private open(): Promise<void> {
    const token = this.token();
    return token ? this.store.load(token) : this.store.bootstrapFromSession(this.turf() ?? null);
  }
}
