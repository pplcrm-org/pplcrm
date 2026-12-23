import { BaseRepository } from '../../../lib/base.repo';
import { HAS_SURVEY_ANSWERS, SURVEY_OUTCOME, toSurveyAnswers, type SurveyAnswers } from '../../../lib/door-survey';
import { pinnedCampaignId } from '../../../lib/tenant-context';

/** The phone result that wrote a survey, and the turf it was sent for. */
export interface SurveyRef {
  op_id: string;
  turf_id: string;
}

/**
 * The activity module's reads on tables it does not own. They live here, and not in the owning
 * modules' repositories, so that the activity controller adds no import between modules.
 * The methods inherited from BaseRepository are not used.
 */
export class ActivityRelatedRecordsRepo extends BaseRepository<'turf_knocks'> {
  constructor() {
    super('turf_knocks');
  }

  /**
   * The note and issues of the surveys these phone results wrote, keyed by the result's id. Someone
   * limited to one campaign gets those of its turfs only: a note is that campaign's own work (§15).
   */
  public async getSurveyAnswersByOp(input: {
    tenant_id: string;
    surveys: SurveyRef[];
  }): Promise<Map<string, SurveyAnswers>> {
    if (input.surveys.length === 0) return new Map();
    const campaignId = pinnedCampaignId();
    const rows = await this.db
      .selectFrom('turf_knocks')
      .innerJoin('turfs', (join) =>
        join.onRef('turfs.id', '=', 'turf_knocks.turf_id').onRef('turfs.tenant_id', '=', 'turf_knocks.tenant_id'),
      )
      .select(['turf_knocks.client_knock_id', 'turf_knocks.notes', 'turf_knocks.issues'])
      .where('turf_knocks.tenant_id', '=', input.tenant_id)
      .where('turf_knocks.turf_id', 'in', [...new Set(input.surveys.map((s) => s.turf_id))])
      .where(
        'turf_knocks.client_knock_id',
        'in',
        input.surveys.map((s) => s.op_id),
      )
      .where('turf_knocks.outcome', '=', SURVEY_OUTCOME)
      .where(HAS_SURVEY_ANSWERS)
      .$if(campaignId !== null, (qb) => qb.where('turfs.campaign_id', '=', campaignId))
      .execute();
    return new Map(rows.map((r) => [String(r.client_knock_id), toSurveyAnswers(r)]));
  }
}
