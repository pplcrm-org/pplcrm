import { Component, computed, input } from '@angular/core';

/** What the small badge on a person's circle says about them. */
export type AvatarStatus = 'do-not-contact' | 'volunteer' | 'staff';

/** The fields of a person that decide the badge. */
interface PersonStanding {
  do_not_contact?: unknown;
  volunteer_status?: unknown;
  staff_status?: unknown;
}

interface AvatarBadge {
  label: string;
  class: string;
}

const FORMER = 'former';

const STATUS_BADGES: Readonly<Record<AvatarStatus, AvatarBadge>> = {
  'do-not-contact': { label: 'Do not contact', class: 'bg-error text-error-content' },
  volunteer: { label: 'Volunteer', class: 'bg-success text-success-content' },
  staff: { label: 'Staff', class: 'bg-primary text-primary-content' },
};

/** Written out in full, because Tailwind only generates the classes it can read in the source. */
const TONE_CLASSES = [
  'bg-avatar-1 text-avatar-1-content',
  'bg-avatar-2 text-avatar-2-content',
  'bg-avatar-3 text-avatar-3-content',
  'bg-avatar-4 text-avatar-4-content',
  'bg-avatar-5 text-avatar-5-content',
  'bg-avatar-6 text-avatar-6-content',
] as const;
const NO_NAME_CLASS = 'bg-primary/15 text-primary';

const HASH_FACTOR = 31;
const HASH_LIMIT = 1_000_003;

const REM_PER_SIZE = 0.25;
const FONT_SHARE = 0.4;
const FONT_MIN_REM = 0.5;
const BADGE_SHARE = 0.36;
const BADGE_MIN_REM = 0.8125;

/** The first and the last word of a name. Middle names are left out, because not every page has them. */
function outerWords(name: string | null | undefined): string[] {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  return words.length > 1 ? [words[0] ?? '', words[words.length - 1] ?? ''] : words;
}

/** "JS" for "Jane A. Smith", "C" for "Cher", "?" for no name. Also for a map pin, where no component fits. */
export function initialsOf(name: string | null | undefined): string {
  return (
    outerWords(name)
      .map((word) => word.charAt(0))
      .join('')
      .toUpperCase() || '?'
  );
}

/** The colours of a name's circle: the same name gets the same ones on every page. They carry no meaning. */
export function avatarToneClass(name: string | null | undefined): string {
  const key = outerWords(name).join(' ').toLowerCase();
  if (!key) return NO_NAME_CLASS;
  let hash = 0;
  for (const char of key) hash = (hash * HASH_FACTOR + (char.codePointAt(0) ?? 0)) % HASH_LIMIT;
  return TONE_CLASSES[hash % TONE_CLASSES.length] ?? NO_NAME_CLASS;
}

/**
 * The one badge a person gets. Do-not-contact comes first, because missing it does harm; then volunteer
 * before staff, as the chip beside the name has it. Someone who used to be either gets none for it.
 */
export function avatarStatusOf(person: PersonStanding | null | undefined): AvatarStatus | null {
  if (!person) return null;
  if (person.do_not_contact === true) return 'do-not-contact';
  if (person.volunteer_status && person.volunteer_status !== FORMER) return 'volunteer';
  if (person.staff_status && person.staff_status !== FORMER) return 'staff';
  return null;
}

@Component({
  selector: 'pc-user-avatar',
  template: `
    <div class="avatar" [class.avatar-placeholder]="!avatarUrl()">
      @if (avatarUrl()) {
        <div class="rounded-full ring ring-base-100" [style.width.rem]="sizeRem()" [style.height.rem]="sizeRem()">
          <img [src]="avatarUrl()!" [alt]="name() + ' avatar'" referrerpolicy="no-referrer" />
        </div>
      } @else {
        <div
          class="rounded-full font-bold ring ring-base-100"
          [class]="toneClass()"
          [style.width.rem]="sizeRem()"
          [style.height.rem]="sizeRem()"
          [style.font-size.rem]="fontSizeRem()"
          [attr.aria-hidden]="besideName() ? 'true' : null"
        >
          <span>{{ initials() }}</span>
        </div>
      }
      @if (badge(); as badge) {
        <!-- Each status has its own shape, so that it does not depend on the colour. -->
        <span
          role="img"
          class="absolute -right-1 -bottom-1 grid place-items-center rounded-full ring-2 ring-base-100"
          [class]="badge.class"
          [style.width.rem]="badgeRem()"
          [style.height.rem]="badgeRem()"
          [attr.aria-label]="badge.label"
          [attr.title]="badge.label"
        >
          <svg viewBox="0 0 16 16" class="h-full w-full" fill="currentColor" aria-hidden="true">
            @switch (status()) {
              @case ('do-not-contact') {
                <rect x="4" y="6.75" width="8" height="2.5" rx="1.25" />
              }
              @case ('volunteer') {
                <path d="M8 12.6 4 8.7a2.5 2.5 0 0 1 4-3 2.5 2.5 0 0 1 4 3z" />
              }
              @case ('staff') {
                <path d="m8 3.4 1.4 3 3.3.4-2.4 2.2.6 3.3L8 10.7l-2.9 1.6.6-3.3-2.4-2.2 3.3-.4z" />
              }
            }
          </svg>
        </span>
      }
    </div>
  `,
  host: { class: 'contents' },
})
export class UserAvatarComponent {
  readonly avatarUrl = input<string | null | undefined>(null);

  readonly name = input.required<string>();

  readonly size = input<number>(8);

  /** The badge on the circle, from `avatarStatusOf(person)`. */
  readonly status = input<AvatarStatus | null>(null);

  /** The name stands beside the circle: a screen reader then skips the initials, but still reads the badge. */
  readonly besideName = input<boolean>(false);

  protected readonly sizeRem = computed(() => this.size() * REM_PER_SIZE);
  protected readonly fontSizeRem = computed(() => Math.max(FONT_MIN_REM, this.sizeRem() * FONT_SHARE));
  protected readonly badgeRem = computed(() => Math.max(BADGE_MIN_REM, this.sizeRem() * BADGE_SHARE));

  protected readonly initials = computed(() => initialsOf(this.name()));
  protected readonly toneClass = computed(() => avatarToneClass(this.name()));
  protected readonly badge = computed<AvatarBadge | null>(() => {
    const status = this.status();
    return status ? STATUS_BADGES[status] : null;
  });
}
