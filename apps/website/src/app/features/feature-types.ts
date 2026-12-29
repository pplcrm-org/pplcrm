import type { Feature } from '../home/audience-content';
import type { ClosingStory, StoryLink } from '../story/story-types';

export type ChipTone = 'good' | 'warn' | 'info' | 'plain';

/** One cell of a drawn table. With a tone it is drawn as a chip. */
export interface Cell {
  readonly text: string;
  readonly sub?: string;
  readonly tone?: ChipTone;
}

export interface FormField {
  readonly label: string;
  readonly value?: string;
}

/** A drawing of one screen, filled with sample data. */
export type FeatureArt =
  | {
      readonly kind: 'table';
      readonly title: string;
      readonly note: string;
      readonly columns: readonly string[];
      readonly rows: readonly (readonly Cell[])[];
    }
  | {
      readonly kind: 'record';
      readonly name: string;
      readonly facts: readonly FormField[];
      readonly tags: readonly string[];
      readonly tabs: readonly string[];
      readonly entries: readonly { icon: string; text: string; when: string }[];
    }
  | {
      readonly kind: 'thread';
      readonly list: readonly { from: string; subject: string; chip: string; tone: ChipTone }[];
      readonly subject: string;
      readonly message: { from: string; text: string };
      readonly comment: { from: string; text: string };
      readonly reply: { from: string; text: string };
    }
  | {
      readonly kind: 'pair';
      readonly match: string;
      readonly reason: string;
      readonly names: readonly [string, string];
      readonly rows: readonly { label: string; left: string; right: string }[];
    }
  | {
      readonly kind: 'flow';
      readonly trigger: string;
      readonly steps: readonly { icon: string; title: string; detail: string }[];
      readonly settings: readonly FormField[];
    }
  | {
      readonly kind: 'builder';
      readonly title: string;
      readonly settings: readonly Cell[];
      /** The public page that these settings make, if there is one. */
      readonly page?: PageArt;
    }
  | {
      readonly kind: 'newsletter';
      readonly blocks: readonly string[];
      readonly subject: string;
      readonly heading: string;
      readonly paragraphs: readonly string[];
      readonly button: string;
      readonly footer: string;
    }
  | {
      readonly kind: 'stats';
      readonly title: string;
      readonly stats: readonly { label: string; value: string }[];
      readonly bars: readonly { label: string; value: string; percent: number }[];
      readonly links: readonly { label: string; value: string }[];
    }
  | {
      readonly kind: 'receipt';
      readonly title: string;
      readonly number: string;
      readonly organization: string;
      readonly rows: readonly FormField[];
      readonly signatory: string;
    };

/** A public page that a supporter fills in. */
export interface PageArt {
  readonly organization: string;
  readonly heading: string;
  readonly text: string;
  readonly fields: readonly FormField[];
  readonly button: string;
}

/** What a volunteer, guest or donor sees on a phone or tablet. */
export type DeviceArt = { readonly device: 'phone' | 'tablet' } & (
  | { readonly kind: 'page'; readonly page: PageArt }
  | {
      readonly kind: 'list';
      readonly context: string;
      readonly place: string;
      readonly meta: string;
      readonly search?: string;
      readonly rows: readonly { title: string; sub: string; chip: string; tone: ChipTone }[];
      readonly action?: string;
    }
  | {
      readonly kind: 'message';
      readonly from: string;
      readonly subject: string;
      readonly paragraphs: readonly string[];
      readonly button: string;
    }
);

export interface FeatureSection {
  readonly eyebrow: string;
  readonly heading: string;
  readonly intro: string;
  /** The address in the drawn browser window. */
  readonly url: string;
  readonly art: FeatureArt;
  readonly cards: readonly [Feature, Feature, Feature];
}

export interface FeatureGuide {
  readonly plan: string;
  readonly summary: string;
  readonly sections: readonly FeatureSection[];
  /** What the people outside your team see. */
  readonly outside?: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly points: readonly Feature[];
    readonly art: DeviceArt;
  };
  readonly requirements: readonly [Feature, Feature, Feature];
  readonly related: readonly StoryLink[];
  readonly closing: ClosingStory;
}
