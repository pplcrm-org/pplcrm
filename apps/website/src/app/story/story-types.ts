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
  | { readonly kind: 'shifts'; readonly shifts: readonly ShiftRow[] }
  | { readonly kind: 'chart'; readonly caption: string };

/** One time the person got in touch or took part, and what that adds to her record. */
export interface RecordStep {
  readonly when: string;
  /** How the organization knows her from then on: a label on the drawing. */
  readonly label: string;
  readonly event: string;
  readonly result: string;
  readonly link: StoryLink;
}

export interface RecordStory {
  readonly heading: string;
  readonly intro: string;
  readonly firstName: string;
  readonly lastName: string;
  /** Six, one for each place in the drawing, clockwise from the top left. */
  readonly steps: readonly [RecordStep, RecordStep, RecordStep, RecordStep, RecordStep, RecordStep];
}

/** A question that a list answers. `rules` are fields of the list builder (list-rule-fields.ts). */
export interface RecordQuestion {
  readonly question: string;
  readonly rules: readonly string[];
  readonly next: string;
}

export interface QuestionsStory {
  readonly heading: string;
  readonly intro: string;
  readonly questions: readonly [RecordQuestion, RecordQuestion, RecordQuestion];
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
  readonly body: string;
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

/** The sections between the top of a page and its prices. Each page shows the ones its organization uses. */
export type StoryBand = 'chat' | 'record' | 'questions' | 'field' | 'features';

/** The list of feature pages on a page: which groups come first, and which features it leaves out. */
export interface FeaturesStory {
  readonly heading: string;
  readonly intro: string;
  /** Group labels from feature-list.ts, in the order this organization cares about them. */
  readonly groups: readonly string[];
  /** Addresses of the feature pages this organization seldom needs. */
  readonly without: readonly string[];
  /** Says what was left out, before the link to all features. Empty when nothing was. */
  readonly more: string;
}

export interface PageStory {
  /** In the order they are shown. `record` is on every page: the "See features" button leads to it. */
  readonly bands: readonly StoryBand[];
  readonly features: FeaturesStory;
  readonly record: RecordStory;
  readonly questions: QuestionsStory;
  readonly chat: ChatStory;
  readonly field: FieldStory;
  /** What the two steps up bring, in the words of the page's organization. */
  readonly plans: { readonly movement: string; readonly campaign: string };
  readonly closing: ClosingStory;
}
