import { z } from 'zod';

/**
 * A workspace's own domain for its public pages: `www.example.org` in place of `<slug>.pplforms.com`.
 * The rules for the host name are here, for the box in Workspace settings and for the server.
 *
 * The customer adds one DNS record at their own provider, a CNAME from the host name to
 * `CustomDomainDetail.target`. A CNAME cannot sit on a bare domain (`example.org`), so the host name
 * needs a first part such as `www`.
 */

/** The longest host name DNS allows. */
export const CUSTOM_DOMAIN_MAX = 253;

export type CustomDomainProblem = 'empty' | 'long' | 'characters' | 'bare' | 'ours';

export const CUSTOM_DOMAIN_PROBLEM_MESSAGES: Record<CustomDomainProblem, string> = {
  empty: 'Enter a domain, such as www.example.org.',
  long: 'That domain is too long.',
  characters: 'Enter only the domain, such as www.example.org, with no https:// and nothing after it.',
  bare: 'Add a first part, such as www.example.org. A domain without one cannot point to pplCRM.',
  ours: 'That domain belongs to pplCRM. Enter a domain of your own.',
};

export const CUSTOM_DOMAIN_TAKEN_MESSAGE =
  'That domain is already connected to another workspace. If it is yours, contact support.';

/** Domains of pplCRM itself, which no workspace can connect. */
const OUR_DOMAINS = ['pplcrm.com', 'pplforms.com', 'localhost'];

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** The last part of a real domain: letters only, so an IP address is not one. */
const TOP_LEVEL = /^[a-z]{2,63}$/;

/**
 * What someone typed or pasted, as a host name: lower case, without `https://`, a path or a final dot.
 * Anything else that is wrong with it is left in, for `customDomainProblem` to name.
 */
export function normCustomDomain(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
    .replace(/\.$/, '');
}

/** What is wrong with a host name, or null when a workspace could connect it. */
export function customDomainProblem(value: string): CustomDomainProblem | null {
  const host = normCustomDomain(value);
  if (host === '') return 'empty';
  if (host.length > CUSTOM_DOMAIN_MAX) return 'long';
  const labels = host.split('.');
  const top = labels.at(-1) ?? '';
  if (!labels.every((label) => LABEL.test(label)) || (labels.length > 1 && !TOP_LEVEL.test(top))) return 'characters';
  if (OUR_DOMAINS.some((ours) => host === ours || host.endsWith(`.${ours}`))) return 'ours';
  if (labels.length < 3) return 'bare';
  return null;
}

/** The first part of a host name, which is the "name" or "host" of the DNS record: `www` for `www.example.org`. */
export function customDomainRecordName(host: string): string {
  const labels = host.split('.');
  // Everything before the last two parts. A provider shows the rest by itself.
  return labels.slice(0, Math.max(1, labels.length - 2)).join('.');
}

/** A host name as it is stored: normalised, and refused with its reason when a rule is broken. */
export const CustomDomainSchema = z
  .string()
  .max(CUSTOM_DOMAIN_MAX + 20)
  .transform(normCustomDomain)
  .superRefine((host, ctx) => {
    const problem = customDomainProblem(host);
    if (problem !== null) ctx.addIssue({ code: 'custom', message: CUSTOM_DOMAIN_PROBLEM_MESSAGES[problem] });
  });

export const ConnectCustomDomainObj = z.object({ domain: CustomDomainSchema });

/** Where a connected domain stands. */
export type CustomDomainStatus =
  /** The DNS record has not been seen yet, or the certificate is still being issued. */
  | 'pending'
  /** Visitors reach the workspace's pages at the domain. */
  | 'active';

/** What Workspace settings shows about the add-on and the domain. */
export interface CustomDomainDetail {
  /** Whether this server can sell and serve custom domains at all. When false, nothing is offered. */
  available: boolean;
  /** Whether a paid plan is in place, without which the add-on cannot be bought. */
  canBuy: boolean;
  /** What the add-on costs on the workspace's billing interval: '$10 a month'. */
  price: string;
  /** Null without the add-on. */
  addon: {
    /** End of the period that is paid for, as an ISO time: the next charge, or the last day when `cancelled`. */
    endsAt: string | null;
    cancelled: boolean;
    paymentFailed: boolean;
  } | null;
  /** Null when no domain is connected. */
  domain: {
    host: string;
    status: CustomDomainStatus;
    /** The DNS record the customer adds: a CNAME from `name` (of `host`) to `target`. */
    record: { type: 'CNAME'; name: string; target: string };
    /** What Cloudflare says is still wrong, in its words, when it says so. */
    problem: string | null;
  } | null;
}
