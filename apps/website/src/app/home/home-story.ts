import { Component, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PLANS_BY_KEY, emailCapForQuantity, priceForQuantity, subscriberCapForQuantity } from '@common';

type RoleId = 'caller' | 'subscriber' | 'donor' | 'volunteer' | 'guest' | 'neighbour';

interface Role {
  readonly id: RoleId;
  readonly label: string;
  /** Centre of the button, in the units of the diagram's 100 × 92 viewBox. */
  readonly x: number;
  readonly y: number;
}

interface ShiftRow {
  readonly name: string;
  readonly time: string;
  /** Initials of the people who signed up. */
  readonly people: readonly string[];
  /** One entry for each place nobody has taken yet. */
  readonly open: readonly number[];
}

const DIAGRAM_HEIGHT = 92;

const ROLES: readonly Role[] = [
  { id: 'caller', label: 'Caller', x: 26, y: 13 },
  { id: 'subscriber', label: 'Subscriber', x: 74, y: 13 },
  { id: 'donor', label: 'Donor', x: 84, y: 46 },
  { id: 'volunteer', label: 'Volunteer', x: 74, y: 79 },
  { id: 'guest', label: 'Guest', x: 26, y: 79 },
  { id: 'neighbour', label: 'Neighbour', x: 16, y: 46 },
];

const SHIFTS: readonly ShiftRow[] = [
  { name: 'Food drive', time: 'Saturday, 10 am', people: ['ER', 'HB', 'JB'], open: [] },
  { name: 'Front desk', time: 'Saturday, 1 pm', people: ['KL'], open: [1] },
  { name: 'Clean-up', time: 'Saturday, 4 pm', people: ['GA', 'TA'], open: [1, 2] },
];

/** Sample monthly totals for the donations chart, as bar heights in its 160-unit viewBox. */
const GIVING_BARS = [46, 58, 58, 74, 82, 104, 118, 150].map((height, index) => ({ height, x: index * 52 }));

/** Initials of the people in the sample workspace that the hero screenshot shows. */
const INITIALS = 'ER MR SR HB JB BO DO DO KL ML PN SN AB FB CM RM GA TA PD SD AN CN KH LH NH OH'.split(' ');
const CROWD_COLORS = [
  'bg-mint text-night',
  'bg-sky text-night',
  'bg-night-soft text-white',
  'bg-mist text-night',
  'bg-primary text-white',
] as const;
const CROWD_SIZE = 52;
/** Steps through the initials and colors so that neighbours in the grid differ. */
const CROWD = Array.from({ length: CROWD_SIZE }, (_, i) => ({
  id: i,
  initials: INITIALS[(i * 7) % INITIALS.length],
  color: CROWD_COLORS[(i * 3 + Math.floor(i / 7)) % CROWD_COLORS.length],
}));

/** Everything below the hero on the homepage. The four /for/ pages have their own sections. */
@Component({
  selector: 'pc-home-story',
  imports: [RouterLink],
  templateUrl: './home-story.html',
  styleUrl: './home-story.css',
  host: { class: 'block text-night' },
})
export class HomeStory {
  public readonly signupUrl = input.required<string>();

  protected readonly roles = ROLES.map((role) => ({ ...role, top: (role.y / DIAGRAM_HEIGHT) * 100 }));
  protected readonly selected = signal<RoleId>('caller');

  protected readonly shifts = SHIFTS;
  protected readonly givingBars = GIVING_BARS;
  protected readonly crowd = CROWD;

  protected readonly seats = PLANS_BY_KEY.free.seats;
  protected readonly subscribers = subscriberCapForQuantity('free', 1).toLocaleString('en-CA');
  protected readonly sends = emailCapForQuantity('free', 1).toLocaleString('en-CA');
  protected readonly grassroots = priceForQuantity('grassroots', 1);
  protected readonly movement = priceForQuantity('movement', 1);
}
