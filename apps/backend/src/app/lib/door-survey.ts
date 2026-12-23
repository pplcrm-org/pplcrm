import { sql } from 'kysely';

/** The outcome of a knock on which a survey was taken. */
export const SURVEY_OUTCOME = 'conversation';

/** What a volunteer wrote down in one survey: the free text, and the issues they ticked. */
export interface SurveyAnswers {
  note: string | null;
  issues: string[];
}

/** True for a row of `turf_knocks` whose survey holds free text or a ticked issue. */
export const HAS_SURVEY_ANSWERS = sql<boolean>`(
  NULLIF(BTRIM(turf_knocks.notes), '') IS NOT NULL OR COALESCE(CARDINALITY(turf_knocks.issues), 0) > 0
)`;

export function toSurveyAnswers(row: { notes: string | null; issues: unknown }): SurveyAnswers {
  return {
    note: row.notes?.trim() || null,
    issues: Array.isArray(row.issues) ? row.issues.map(String) : [],
  };
}
