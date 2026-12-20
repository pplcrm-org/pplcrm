import type { PublishedBoundaryEntry } from '@common';

/**
 * Types shared by the boundary map settings page (`boundaries-settings.ts`), its shared state
 * (`boundaries-settings.state.ts`) and its view components (`parts/`).
 */

/** What the page is showing. These are modes rather than routes; "All maps" is the way back. */
export type BoundariesMode = 'list' | 'draw-new' | 'upload' | 'map' | 'catalog';

/**
 * One published map as the picker lists it: the catalog entry plus what this workspace knows about
 * it. `added` is why the entry stays visible instead of disappearing — a map already in the
 * workspace should read as done, not as missing.
 */
export interface CatalogRow {
  entry: PublishedBoundaryEntry;
  /** True when this workspace already holds this map. */
  added: boolean;
  /** True when a campaign in this workspace contests an office this map covers. */
  suggested: boolean;
  /** Download size, written the way a person reads it. */
  size: string;
}

/** The set form, shared by "draw a new map" and "upload a map". Values are strings from selects. */
export interface SetFormValue {
  label: string;
  jurisdiction: string;
  role: string;
  region: string;
  chamber: string;
  vintage: string;
  description: string;
}

/** The catalog picker's search box. A form because `pc-input` binds a signal-form field. */
export interface CatalogSearchValue {
  search: string;
}

/** The upload form's own two questions: which property holds the name, and which holds the code. */
export interface UploadFormValue {
  nameProperty: string;
  codeProperty: string;
}

/** Naming one area, used both for a shape just drawn and for renaming a saved one. */
export interface AreaFormValue {
  name: string;
  code: string;
}
