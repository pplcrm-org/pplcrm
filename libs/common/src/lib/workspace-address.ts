import { z } from 'zod';

import { RESERVED_SUBDOMAINS, slugifyHandle } from './utils';

/**
 * The address of a workspace: the first part of `<address>.pplforms.com`, stored in `tenants.slug`.
 *
 * It is the organization's public name on the web. Its website, forms, event and shift pages,
 * donation pages and the unsubscribe links of its email are all under it, and a workspace without a
 * sending domain of its own sends email as `<address>@send.pplcrm.com`. It is chosen at sign-up and
 * can be changed in Workspace settings.
 *
 * An address that a workspace gave up stays with that workspace (`tenants.former_slugs`): the pages
 * at the old address keep working, and nobody else can take it and receive the visitors of links
 * that were already shared.
 */

export const WORKSPACE_ADDRESS_MIN = 3;
/** The same cap as `slugifyHandle`, so a suggested address is always short enough. */
export const WORKSPACE_ADDRESS_MAX = 40;

/** How many times an address can be changed within the window. Going back to a former one is free. */
export const WORKSPACE_ADDRESS_CHANGES_MAX = 3;
export const WORKSPACE_ADDRESS_CHANGE_WINDOW_DAYS = 30;

/** Names that nobody can choose, besides the reserved subdomains: pplCRM's own and ones kept for later. */
const KEPT_ADDRESSES = new Set<string>(['pplcrm', 'pplforms', 'send', 'sites']);

/** Letters and digits in groups joined by single hyphens: a DNS label with no hyphen at either end. */
const ADDRESS_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type WorkspaceAddressProblem = 'empty' | 'short' | 'long' | 'characters' | 'reserved';

export const WORKSPACE_ADDRESS_PROBLEM_MESSAGES: Record<WorkspaceAddressProblem, string> = {
  empty: 'Enter an address.',
  short: `Use at least ${WORKSPACE_ADDRESS_MIN} characters.`,
  long: `Use at most ${WORKSPACE_ADDRESS_MAX} characters.`,
  characters: 'Use only letters, numbers and hyphens, with no hyphen at the start or the end.',
  reserved: 'That address is not available. Try another.',
};

export const WORKSPACE_ADDRESS_TAKEN_MESSAGE = 'That address is already in use. Try another.';

export const WORKSPACE_ADDRESS_LIMIT_MESSAGE =
  `You can change your address ${WORKSPACE_ADDRESS_CHANGES_MAX} times in ${WORKSPACE_ADDRESS_CHANGE_WINDOW_DAYS} days. ` +
  'Try again later, or go back to an address you used before.';

/** The stored form of what someone typed: no spaces around it, lower case. */
export function normWorkspaceAddress(value: string): string {
  return value.trim().toLowerCase();
}

/** What is wrong with an address as written, or null. Says nothing about whether it is taken. */
export function workspaceAddressProblem(value: string): WorkspaceAddressProblem | null {
  const address = normWorkspaceAddress(value);
  if (address === '') return 'empty';
  if (!ADDRESS_SHAPE.test(address)) return 'characters';
  if (address.length < WORKSPACE_ADDRESS_MIN) return 'short';
  if (address.length > WORKSPACE_ADDRESS_MAX) return 'long';
  if (RESERVED_SUBDOMAINS.has(address) || KEPT_ADDRESSES.has(address)) return 'reserved';
  return null;
}

/** An address made from the organization's name, or '' when the name gives nothing usable. */
export function suggestWorkspaceAddress(name: string): string {
  const address = slugifyHandle(name);
  return workspaceAddressProblem(address) === null ? address : '';
}

/** An address that is well formed. Whether it is free is the server's to say. */
export const WorkspaceAddressSchema = z
  .string()
  .max(200)
  .transform(normWorkspaceAddress)
  .superRefine((address, ctx) => {
    const problem = workspaceAddressProblem(address);
    if (problem !== null) ctx.addIssue({ code: 'custom', message: WORKSPACE_ADDRESS_PROBLEM_MESSAGES[problem] });
  });

/** Any text: the answer says what is wrong with it, so a half-typed address is not an error. */
export const CheckWorkspaceAddressObj = z.object({ slug: z.string().max(200) });
export const ChangeWorkspaceAddressObj = z.object({ slug: WorkspaceAddressSchema });

export type CheckWorkspaceAddressType = z.infer<typeof CheckWorkspaceAddressObj>;
export type ChangeWorkspaceAddressType = z.infer<typeof ChangeWorkspaceAddressObj>;

/** Whether an address can be taken, and what to tell the person if not. */
export type WorkspaceAddressCheck =
  { available: true; slug: string } | { available: false; slug: string; message: string };

/** One address a workspace used before, as stored in `tenants.former_slugs`. */
export interface FormerWorkspaceAddress {
  slug: string;
  /** When the workspace stopped using it, as an ISO date and time. */
  at: string;
}

/** What Workspace settings shows about the address. */
export interface WorkspaceAddressDetail {
  slug: string;
  /** `pplforms.com` in production. */
  baseDomain: string;
  /** Addresses used before, newest first. They still open the workspace's pages. */
  former: string[];
  /** How many more changes to a new address the workspace has now. */
  changesLeft: number;
}

/** The former addresses as stored, without anything that is not one. */
export function normFormerWorkspaceAddresses(value: unknown): FormerWorkspaceAddress[] {
  if (!Array.isArray(value)) return [];
  const out: FormerWorkspaceAddress[] = [];
  for (const entry of value as unknown[]) {
    if (entry == null || typeof entry !== 'object') continue;
    const { slug, at } = entry as { slug?: unknown; at?: unknown };
    if (typeof slug === 'string' && slug !== '' && typeof at === 'string') out.push({ slug, at });
  }
  return out;
}

/** How many more changes to a new address are allowed at `now`. */
export function workspaceAddressChangesLeft(former: readonly FormerWorkspaceAddress[], now: Date): number {
  const windowStart = now.getTime() - WORKSPACE_ADDRESS_CHANGE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const recent = former.filter((entry) => new Date(entry.at).getTime() > windowStart).length;
  return Math.max(0, WORKSPACE_ADDRESS_CHANGES_MAX - recent);
}
