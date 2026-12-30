import type { RawBuilder } from 'kysely';
import { sql } from 'kysely';

/**
 * The issues a person named in a survey of one campaign, at the door or on a survey form: one `answer`
 * per row, correlated to the outer `persons` row.
 *
 * What people tell one campaign stays with it. That is why these are not the shared issue labels of the
 * contact, and why the campaign is part of the query: '0' (no campaign) gives no answers.
 *
 * A survey form sends the ticked issues as one text with commas between them.
 */
export function surveyIssueAnswers(campaignId: string): RawBuilder<{ answer: string }> {
  return sql`
    SELECT unnest(k.issues) AS answer
    FROM turf_knocks AS k
    JOIN turfs AS t ON t.id = k.turf_id AND t.tenant_id = k.tenant_id
    WHERE k.tenant_id = persons.tenant_id AND k.person_id = persons.id AND t.campaign_id = ${campaignId}
    UNION ALL
    SELECT btrim(part) AS answer
    FROM form_submissions AS fs
    JOIN web_forms AS wf ON wf.id = fs.form_id AND wf.tenant_id = fs.tenant_id
    CROSS JOIN LATERAL regexp_split_to_table(fs.answers ->> 'issues', ',') AS part
    WHERE fs.tenant_id = persons.tenant_id AND fs.person_id = persons.id
      AND wf.campaign_id = ${campaignId} AND btrim(part) <> ''
  `;
}
