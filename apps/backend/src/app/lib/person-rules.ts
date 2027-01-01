import type { Kysely, Transaction } from 'kysely';

import type { QueryBuilderNode } from '../../../../../libs/common/src';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

/**
 * Which of a few people meet smart-list rules. The rules are read by the People page's own query, so an
 * automation and a list can never disagree about who matches.
 *
 * The People module provides the answer and automations ask for it. Neither imports the other: they are
 * joined in `modules/event-subscribers.ts`, as announced events are.
 */
export interface PersonRulesQuestion {
  tenantId: string;
  personIds: readonly string[];
  rules: QueryBuilderNode;
  /** The campaign whose support levels, gifts, knocks and survey answers the rules read. */
  campaignId: string | null;
}

type PersonRulesMatcher = (
  question: PersonRulesQuestion,
  db?: Kysely<Models> | Transaction<Models>,
) => Promise<Set<string>>;

let matcher: PersonRulesMatcher | undefined;

export function providePersonRulesMatcher(provided: PersonRulesMatcher): void {
  matcher = provided;
}

/** The ids of those people who meet the rules. */
export async function peopleMeetingRules(
  question: PersonRulesQuestion,
  db?: Kysely<Models> | Transaction<Models>,
): Promise<Set<string>> {
  if (question.personIds.length === 0) return new Set();
  if (!matcher) {
    throw new Error('peopleMeetingRules: call installDomainEventSubscribers() at startup.');
  }
  return matcher(question, db);
}
