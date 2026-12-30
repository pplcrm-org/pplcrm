export type Tone = 'night' | 'mint' | 'mist';

export interface StoryLink {
  readonly label: string;
  readonly path: string;
}

/** One line on a card. `done` and `open` stand out from the plain rows. */
export interface StoryRow {
  readonly text: string;
  readonly tag: string;
  readonly look?: 'highlight' | 'open';
}

export interface ShiftRow {
  readonly name: string;
  readonly time: string;
  /** Initials of the people who signed up. */
  readonly people: readonly string[];
  /** How many places nobody has taken yet. */
  readonly open: number;
}

/** The small illustrations that go with a piece of copy. */
export type StoryArt =
  | { readonly kind: 'rows'; readonly rows: readonly StoryRow[] }
  | { readonly kind: 'email'; readonly subject: string; readonly to?: string }
  | { readonly kind: 'gifts'; readonly label: string }
  | { readonly kind: 'ticket'; readonly event: string; readonly guest: string; readonly status: string }
  | { readonly kind: 'home'; readonly address: string; readonly tags: readonly [string, ...string[]] }
  | { readonly kind: 'shifts'; readonly shifts: readonly ShiftRow[] }
  | { readonly kind: 'chart'; readonly caption: string };

/** One way an organization may know the person. */
export interface PersonRole {
  readonly label: string;
  readonly heading: string;
  readonly art: StoryArt;
  readonly link: StoryLink;
}

export interface PersonStory {
  readonly heading: string;
  readonly intro: string;
  readonly firstName: string;
  readonly lastName: string;
  /** Six, one for each place in the drawing, clockwise from the top left. */
  readonly roles: readonly [PersonRole, PersonRole, PersonRole, PersonRole, PersonRole, PersonRole];
}

export interface ChatStory {
  readonly quote: string;
  readonly body: string;
  readonly link: StoryLink;
  readonly question: { readonly from: string; readonly text: string };
  readonly between: string;
  readonly answer: { readonly from: string; readonly text: string };
  readonly result: string;
}

/** The words on the canvassing map: what the section says, and what one resident answered. */
export interface FieldStory {
  readonly heading: string;
  readonly answer: string;
}

export interface StoryTile {
  readonly tone: Tone;
  readonly label: string;
  readonly heading: string;
  readonly body: string;
  readonly link: StoryLink;
  readonly art: StoryArt;
}

export interface TilesStory {
  readonly heading: string;
  /** The first is as wide as the page, the other two stand side by side. */
  readonly tiles: readonly [StoryTile, StoryTile, StoryTile];
  /** Which plan each of the tools needs. */
  readonly planNote: string;
}

export interface ClosingStory {
  readonly heading: string;
  readonly body: string;
}

export interface PageStory {
  readonly person: PersonStory;
  readonly chat: ChatStory;
  readonly field: FieldStory;
  readonly tiles: TilesStory;
  readonly plans: { readonly grassroots: string; readonly movement: string; readonly campaign: string };
  readonly closing: ClosingStory;
}
