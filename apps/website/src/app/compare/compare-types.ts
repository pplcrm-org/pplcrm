import type { GatedFeature } from '@common';

import type { FeatureKey } from './compare-features';

/**
 * How far a product covers a feature. "unlisted" is not "no": we looked in the maker's
 * documentation and found nothing, which is all we can say.
 */
export type Support = 'yes' | 'partial' | 'addon' | 'integration' | 'no' | 'unlisted';

/** What another product does for one feature, with the page of its maker that says so. */
export interface ToolAnswer {
  readonly support: Support;
  readonly note: string;
  /** The plan or product it needs, in the maker's own words. Left out when every plan has it. */
  readonly plan?: string;
  /** Required for every answer except "unlisted". */
  readonly source?: string;
}

export interface OwnAnswer {
  /** "addon" is for the features of the Campaign add-on, which is sold on top of a paid plan. */
  readonly support: Exclude<Support, 'integration' | 'unlisted'>;
  readonly note: string;
  /** The plan comes from the billing code, so a feature that moves to another plan moves here too. */
  readonly gate?: GatedFeature;
  /** What it needs, in words, for a limit that is not one of the gated features. Used in place of `gate`. */
  readonly plan?: string;
  /** A page of this site that explains the feature. */
  readonly link?: `/${string}`;
}

export interface CompareFeature {
  readonly key: string;
  readonly label: string;
  readonly own: OwnAnswer;
}

export interface CompareGroup {
  readonly id: string;
  readonly label: string;
  readonly features: readonly CompareFeature[];
}

export interface ToolComparison {
  /** When the other product is the better choice, stated plainly. */
  readonly chooseThem: readonly string[];
  readonly chooseUs: readonly string[];
  /** When these answers were read, if that isn’t `VERIFIED_ON`. */
  readonly verifiedOn?: string;
  /** Something a reader must know to read the column, such as products that are sold separately. */
  readonly readingNote?: string;
  readonly answers: Readonly<Record<FeatureKey, ToolAnswer>>;
}
