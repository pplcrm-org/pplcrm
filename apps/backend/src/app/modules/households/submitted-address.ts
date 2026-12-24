import { ADDRESS_MAX_LENGTH } from '@common';
import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models, OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import { fingerprintFull, fingerprintStreet } from '../../lib/address-normalize';
import { fitText, readAnswer } from '../../lib/public-submission';
import { HouseholdRepo } from './repositories/households.repo';

/**
 * The address a visitor typed on a public page, and the household it belongs to. The one place for
 * this: web forms, event registrations and volunteer sign-ups all call
 * `findOrCreateSubmittedAddressHousehold`. The imports of people and households share its lock.
 */

/** The parts of an address a public page asks for. A part that was not sent is null. */
export interface SubmittedAddress {
  street1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  country: string | null;
}

const ADDRESS_PARTS = ['street1', 'city', 'state', 'zip', 'country'] as const;

/**
 * The address in a submission's answers, each part under any accepted spelling and cut to the length
 * the household form allows, or null when no part was sent.
 */
export function readSubmittedAddress(answers: Readonly<Record<string, string>>): SubmittedAddress | null {
  const address: SubmittedAddress = { street1: null, city: null, state: null, zip: null, country: null };
  // Cut because staff save a household whole, like a person: a longer text would block every later edit.
  for (const part of ADDRESS_PARTS) address[part] = fitText(readAnswer(answers, part), ADDRESS_MAX_LENGTH[part]);
  return ADDRESS_PARTS.some((part) => address[part] !== null) ? address : null;
}

/**
 * Makes other imports and submissions with one of these addresses wait until this transaction ends, so
 * that a household at a new address is created once. Look for the household again afterwards: the one
 * waited for may have created it. The locks are taken in one order, so that two files with the same
 * addresses wait for each other instead of blocking each other.
 */
export async function lockHouseholdAddresses(
  trx: Transaction<Models>,
  tenant_id: string,
  fullFingerprints: string[],
): Promise<void> {
  if (fullFingerprints.length === 0) return;
  const names = fullFingerprints.map((fp) => `household-address:${tenant_id}:${fp}`);
  await sql`SELECT pg_advisory_xact_lock(key)
    FROM (
      SELECT DISTINCT hashtext(name) AS key FROM unnest(${names}::text[]) AS name ORDER BY key OFFSET 0
    ) AS keys`.execute(trx);
}

/**
 * The household of a person who has just been created from a public submission. Call it only for such
 * a person: a visitor can type anyone's email address, so an existing contact is never moved.
 *
 * An address with a street belongs to the workspace, not to one campaign: the household already at that
 * address is used, whichever campaign it was added in, and otherwise one is created. Without a street
 * the address names a whole town or postal code and says nothing about who lives together, so the
 * person gets a household of their own that keeps the parts they gave (and can hold their yard-sign
 * request until staff complete the address).
 *
 * Must run inside the submission's transaction, after the person was inserted: the insert decides
 * which of two identical submissions is first, so the other one creates no household.
 */
export async function findOrCreateSubmittedAddressHousehold(
  trx: Transaction<Models>,
  input: { tenant_id: string; campaign_id: string; user_id: string; address: SubmittedAddress },
): Promise<string> {
  const { tenant_id, campaign_id, user_id, address } = input;
  const households = new HouseholdRepo();
  const fp_full = fingerprintFull(address);

  if (fp_full) {
    // Two people at one new address: the second waits here until the first has saved the household.
    await lockHouseholdAddresses(trx, tenant_id, [fp_full]);
    const existing = await households.findByFingerprint({ tenant_id, fp_full }, trx);
    if (existing) return String(existing.id);
  }

  const row: OperationDataType<'households', 'insert'> = {
    tenant_id,
    campaign_id,
    createdby_id: user_id,
    updatedby_id: user_id,
    ...address,
    address_fp_street: fingerprintStreet(address),
    address_fp_full: fp_full,
  };
  const created = await households.add({ row }, trx);
  return String(created.id);
}
