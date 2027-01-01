import { signupToReviewEmail, welcomeEmail } from '../../../lib/mail/messages/account';
import { randomBytes } from 'crypto';
import type { Transaction } from 'kysely';
import {
  DATA_REGION_CHOICE_LABELS,
  DATA_RESIDENCY_MIN_PLAN,
  DEFAULT_DATA_REGION_CHOICE,
  DEFAULT_ORG_MODE,
  JURISDICTIONS,
  ORG_MODE_SETTINGS_KEY,
  PLANS_BY_KEY,
  WORKSPACE_ADDRESS_TAKEN_MESSAGE,
  hasRegionPreference,
  hostingRegionFor,
  isChoicePendingRegion,
  isDataRegionChoice,
  isJurisdictionId,
  isOrgMode,
  regionsForCountry,
  suggestWorkspaceAddress,
} from '../../../../../../../libs/common/src';
import type {
  Chamber,
  DataRegionChoice,
  JurisdictionId,
  OrgMode,
  SeatType,
  WorkspaceAddressCheck,
  signUpInputType,
} from '../../../../../../../libs/common/src';
import type {
  GetOperandType,
  Keys,
  Models,
  OperationDataType,
  TablesOperationMap,
} from '../../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../../env';
import { AppError, BadRequestError, ConflictError, InternalError } from '../../../errors/app-errors';
import { isDisposableEmail } from '../../../lib/mail/disposable-email-domains';
import { hashPassword } from '../../../lib/password-hash';
import {
  checkWorkspaceAddress,
  findWorkspaceAddressHolder,
  lockWorkspaceAddresses,
} from '../../../lib/workspace-address';
import { seedStarterForms, seedStarterTags } from '../onboarding-seed';
import { initialApprovalStatus, mintApprovalToken } from '../tenant-approval';
import type { NewTenantApproval } from '../tenant-approval';
import { ensureSystemLists, queueSystemListRefreshes } from '../../lists/system-lists';
import { seedDemoData } from '../../demo/demo-seed';
import { demoDatasetFor } from '../../demo/demo-datasets';
import { AuthServiceBase } from './auth-service-base';
import type { AuthServiceDeps } from './auth-service-base';
import type { AuthSessionService } from './session.service';
import type { AuthVerificationService } from './verification.service';

/** Trimmed text, or null when the value is absent, empty or only whitespace. */
function trimmedOrNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * The office columns for the tenant's permanent office campaign, from the signup wizard's step 2.
 *
 * Every answer is optional — the step carries a "Skip for now" — so this always produces a
 * complete, self-consistent row: jurisdiction 'other' and seat type 'district' when nothing was
 * chosen, matching the column defaults on `campaigns`.
 *
 * It also drops answers that contradict the chosen jurisdiction rather than trusting the input.
 * `signUpInputObj` already refuses those combinations, but `signUp` is reachable from tests and
 * internal callers that build the input by hand (the same reason `mode` and `data_region` are
 * re-defaulted above), and a contradictory row would be rejected the first time anyone opened the
 * campaign edit form.
 */
function resolveSignUpOffice(input: signUpInputType): {
  jurisdiction: JurisdictionId;
  office_region: string | null;
  office_locality: string | null;
  chamber: Chamber | null;
  seat_type: SeatType;
  seat_name: string | null;
  office_title: string | null;
} {
  const jurisdiction: JurisdictionId = isJurisdictionId(input.jurisdiction) ? input.jurisdiction : 'other';
  const spec = JURISDICTIONS[jurisdiction];
  const seatType: SeatType = input.seat_type === 'at_large' && spec.supportsAtLarge ? 'at_large' : 'district';
  const region = trimmedOrNull(input.office_region);

  return {
    jurisdiction,
    // A region the country's list does not contain is dropped, not stored: it would fail the
    // campaign form's own check the moment the campaign was edited.
    office_region: region != null && regionsForCountry(spec.country).some((r) => r.code === region) ? region : null,
    office_locality: trimmedOrNull(input.office_locality),
    // Only US state legislatures have two chambers on two different district maps.
    chamber: spec.usesChamber && (input.chamber === 'upper' || input.chamber === 'lower') ? input.chamber : null,
    seat_type: seatType,
    // An at-large seat covers the whole region or locality, so it has no seat area to name.
    seat_name: seatType === 'at_large' ? null : trimmedOrNull(input.seat_name),
    office_title: trimmedOrNull(input.office_title),
  };
}

/**
 * The workspace settings rows for the signup wizard's step 3, skipping anything left blank.
 *
 * The address is written twice, to two keys that already exist and are already read:
 * `organization.address` backs the Organization section of Workspace settings, and
 * `receipts.org_address` is the registered address every receipt regime prescribes
 * (RECEIPT_ISSUER_FIELDS in libs/common/src/lib/receipt-regimes). Writing both is the point of
 * asking at signup — a workspace that answers step 3 starts with part of its receipt configuration
 * already filled in rather than meeting the requirement the first time it tries to issue a receipt.
 */
function resolveSignUpContactSettings(input: signUpInputType): { key: string; value: string }[] {
  const entries: { key: string; value: string }[] = [];
  const address = trimmedOrNull(input.organization_address);
  if (address) {
    entries.push({ key: 'organization.address', value: address });
    entries.push({ key: 'receipts.org_address', value: address });
  }
  const phone = trimmedOrNull(input.organization_phone);
  if (phone) entries.push({ key: 'organization.phone', value: phone });
  const contactEmail = trimmedOrNull(input.organization_contact_email);
  if (contactEmail) entries.push({ key: 'organization.contact_email', value: contactEmail.toLowerCase() });
  return entries;
}

/**
 * Calls that sign-up makes back through `AuthController`, so that the controller's own member is
 * the one that runs.
 */
export interface AuthSignUpHooks {
  enqueueTenantApprovalRequest(
    trx: Transaction<Models>,
    opts: {
      tenant_id: string;
      token: string;
      organization: string;
      first_name: string;
      email: string;
      data_region: DataRegionChoice;
    },
  ): Promise<void>;
}

/** Sign-up: creates the workspace, its owner and everything a new workspace starts with. */
export class AuthSignUpService extends AuthServiceBase {
  constructor(
    deps: AuthServiceDeps,
    private readonly sessionService: AuthSessionService,
    private readonly verification: AuthVerificationService,
    private readonly hooks: AuthSignUpHooks,
  ) {
    super(deps);
  }

  /** Whether a new workspace could take this address, for the sign-up page. */
  public checkAddress(address: string): Promise<WorkspaceAddressCheck> {
    return checkWorkspaceAddress(this.getRepo().db, address, null);
  }

  public async signUp(input: signUpInputType) {
    const email = input.email.toLowerCase();
    // Zod defaults this, but signUp is also reachable from tests and internal callers that
    // build the input by hand — fall back rather than seeding an undefined mode.
    const orgMode: OrgMode = isOrgMode(input.mode) ? input.mode : DEFAULT_ORG_MODE;
    // Same reasoning as `orgMode` above: Zod defaults it, but internal callers build the
    // input by hand, and an undefined value would land in a NOT NULL column.
    const dataRegion: DataRegionChoice = isDataRegionChoice(input.data_region)
      ? input.data_region
      : DEFAULT_DATA_REGION_CHOICE;
    // Steps 2 and 3 of the signup wizard are skippable, so both of these are allowed to come back
    // empty. Resolved once, before the transaction, and used in three places inside it: the office
    // campaign's columns, the workspace settings rows, and the starter tag wording.
    const office = resolveSignUpOffice(input);
    const contactSettings = resolveSignUpContactSettings(input);
    let token: { auth_token: string; refresh_token: string; refresh_expires_at: Date | null } = {
      auth_token: '',
      refresh_token: '',
      refresh_expires_at: null,
    };

    // Closed beta: the workspace is built in full but held until pplCRM ops approves it
    // (see modules/auth/tenant-approval.ts). While it is pending, signUp deliberately
    // returns no session — the account exists, but nothing can sign into it yet.
    const approval = { status: initialApprovalStatus(), ...mintApprovalToken() };
    const approvalPending = approval.status === 'pending';

    // Anti-abuse: throwaway inboxes are the raw material of spam accounts. A real org signs up
    // with a mailbox it keeps; verification links also die with a temporary inbox anyway.
    if (isDisposableEmail(email)) {
      throw new BadRequestError(
        'Temporary or disposable email addresses cannot be used to sign up. Use your organization or personal mailbox.',
      );
    }

    try {
      await this.verifyUserDoesNotExist(email);
      await this.verification.validateNewPassword(input.password);
      const password = await hashPassword(input.password);

      await this.tenants.transaction().execute(async (trx) => {
        const tenant_id = await this.createTenant(trx, input.organization, input.slug, approval, dataRegion);
        const user = await this.createUser(trx, tenant_id, password, email, input);
        const userId = String(user.id);
        const profile = await this.createProfile(trx, user.id, tenant_id, user.id);
        await this.updateTenantWithAdmin(trx, tenant_id, user.id, user.id);

        // Create the tenant's permanent office context (Campaigns §15). Election
        // campaigns are added later by the user; this one always exists.
        //
        // The office answers from step 2 of the signup wizard land here rather than in a
        // workspace setting, because the office being contested is a property of a campaign:
        // an election campaign added later contests a different seat, and may sit in a
        // different jurisdiction entirely.
        const campaign = await trx
          .insertInto('campaigns')
          .values({
            tenant_id,
            admin_id: user.id,
            createdby_id: user.id,
            updatedby_id: user.id,
            name: `${input.organization} Office`,
            kind: 'office',
            status: 'active',
            ...office,
          })
          .returning('id')
          .executeTakeFirstOrThrow();

        // Create default settings (current_campaign and notifications)
        await trx
          .insertInto('settings')
          .values([
            {
              tenant_id,
              key: 'current_campaign',
              value: { id: Number(campaign.id) },
              createdby_id: user.id,
              updatedby_id: user.id,
            },
            {
              tenant_id,
              key: 'notifications',
              value: false,
              createdby_id: user.id,
              updatedby_id: user.id,
            },
            {
              tenant_id,
              // `settings.value` is jsonb: a bare string is not valid JSON, so this has to
              // go in as `"office"`, not `office`. The `false` above works only because a
              // JSON boolean and a JS boolean serialize identically.
              key: ORG_MODE_SETTINGS_KEY,
              value: JSON.stringify(orgMode),
              createdby_id: user.id,
              updatedby_id: user.id,
            },
            ...contactSettings.map((entry) => ({
              tenant_id,
              key: entry.key,
              value: JSON.stringify(entry.value),
              createdby_id: user.id,
              updatedby_id: user.id,
            })),
          ])
          .execute();

        // Create the tenant's permanent placeholder household and store its ID on
        // the tenant so it can be quickly identified without scanning all households.
        const placeholderHousehold = await trx
          .insertInto('households')
          .values({
            tenant_id,
            campaign_id: campaign.id,
            createdby_id: user.id,
            updatedby_id: user.id,
          })
          .returning('id')
          .executeTakeFirstOrThrow();

        await trx
          .updateTable('tenants')
          .set({ placeholder_household_id: placeholderHousehold.id })
          .where('id', '=', tenant_id)
          .execute();

        // Starter tags/issues and forms survive exit-demo; the demo dataset does
        // not — see modules/demo. Tags first: the demo seeder attaches to them by name.
        await seedStarterTags(
          {
            tenant_id,
            user_id: userId,
            mode: orgMode,
            // So a Toronto ward campaign is not handed a tag about ridings, and an Ohio
            // congressional campaign is not either.
            office: {
              jurisdiction: office.jurisdiction,
              region: office.office_region,
              seatLabelOverride: null,
            },
          },
          trx,
        );
        const starterForms = await seedStarterForms(
          { tenant_id, user_id: userId, campaign_id: campaign.id, mode: orgMode },
          trx,
        );
        // Built-in lists (§8) — product-owned, so they are seeded here rather
        // than with the demo data and survive exiting demo mode.
        await ensureSystemLists({ tenant_id, user_id: userId, campaign_id: String(campaign.id) }, trx);
        // Each mode gets the demo workspace written for it (demo-datasets.ts). A mode with no
        // dataset yet starts clean — `demo_mode_at` stays null, which is already what
        // GoLiveService.demoDone reads.
        const demoDataset = demoDatasetFor(orgMode);
        if (demoDataset) {
          await seedDemoData(
            {
              tenant_id,
              user_id: userId,
              campaign_id: String(campaign.id),
              placeholder_household_id: String(placeholderHousehold.id),
              forms: starterForms,
              dataset: demoDataset,
            },
            trx,
          );
        }
        // Queue the built-ins' first membership refresh AFTER the demo people
        // exist (and in the same transaction — transactional outbox), so the
        // Lists page shows real counts on first visit instead of two zeroes.
        await queueSystemListRefreshes({ tenant_id, user_id: userId, campaign_id: String(campaign.id) }, trx);

        const codeObj = await this.getRepo().addPasswordResetCode(user.id, 'email-verify', trx);
        const verificationCode = codeObj?.password_reset_code;
        // Verification is still worth doing while the workspace waits: by the time ops
        // approves, the address is already confirmed and the owner can sign straight in.
        await this.mailService.enqueueMail(
          {
            to: email,
            tenant_id,
            ...welcomeEmail({ code: verificationCode, approvalPending }),
          },
          trx,
        );

        if (approvalPending) {
          // Enqueued in the same transaction as the tenant (transactional outbox): ops must
          // never get an approve link for a signup that rolled back, and a signup must never
          // land with nobody told to look at it.
          await this.hooks.enqueueTenantApprovalRequest(trx, {
            tenant_id,
            token: approval.token,
            organization: input.organization,
            first_name: input.first_name,
            email,
            data_region: dataRegion,
          });
        } else {
          token = await this.sessionService.createTokens(
            {
              user_id: profile.id,
              tenant_id: String(user.tenant_id),
              name: user.first_name ?? '',
            },
            trx,
          );
        }
      });

      return { ...token, approval_pending: approvalPending };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Something went wrong, please try again', undefined, { cause: err });
    }
  }

  private async createProfile(trx: Transaction<Models>, id: string, tenant_id: string, auth_id: string) {
    const row = { id, tenant_id, auth_id } as OperationDataType<'profiles', 'insert'>;
    const profile = await this.profiles.add({ row }, trx);
    if (!profile) {
      throw new InternalError('Something went wrong, please try again');
    }
    return profile;
  }

  private async createTenant(
    trx: Transaction<Models>,
    name: string,
    chosenSlug: string | undefined,
    approval: NewTenantApproval,
    dataRegion: DataRegionChoice,
  ) {
    // Held until the transaction ends, so the address that was free here is still free at the insert.
    await lockWorkspaceAddresses(trx);
    const slug = chosenSlug ?? (await this.generateTenantSlug(trx, name));
    if (chosenSlug !== undefined && (await this.tenantSlugTaken(trx, chosenSlug))) {
      throw new ConflictError(WORKSPACE_ADDRESS_TAKEN_MESSAGE);
    }
    const row = {
      name,
      slug,
      approval_status: approval.status,
      approval_requested_at: new Date(),
      // Only a workspace that still needs a decision carries a live ops link.
      approval_token_hash: approval.status === 'pending' ? approval.tokenHash : null,
      approved_at: approval.status === 'approved' ? new Date() : null,
      // What the workspace ASKED for — 'any' means it stated no requirement. Only Canada is
      // standing today, so a 'us'/'eu' row records an unfulfilled request rather than
      // describing where the data sits: read it through `hostingRegionFor()` before telling
      // anyone where their data is.
      data_region: dataRegion,
    } as OperationDataType<'tenants', 'insert'>;
    const tenantAddResult = await this.tenants.add({ row }, trx);
    if (!tenantAddResult) {
      throw new InternalError('Something went wrong, please try again');
    }
    return tenantAddResult.id;
  }

  /**
   * An address for a workspace whose sign-up named none: slugify the org name, fall back to a random
   * `org-xxxxxx` when the name yields nothing usable, then suffix on collision. The tenant id isn't
   * known before insert, so the fallback is random rather than id-derived.
   */
  private async generateTenantSlug(trx: Transaction<Models>, name: string): Promise<string> {
    const base = suggestWorkspaceAddress(name) || `org-${randomBytes(4).toString('hex')}`;
    let candidate = base;
    let n = 2;
    while (await this.tenantSlugTaken(trx, candidate)) {
      candidate = `${base}-${n++}`;
    }
    return candidate;
  }

  /** Taken by a workspace that has the address now, or by one that used it before. */
  private async tenantSlugTaken(trx: Transaction<Models>, slug: string): Promise<boolean> {
    return (await findWorkspaceAddressHolder(trx, slug)) !== null;
  }

  private async createUser(
    trx: Transaction<Models>,
    tenant_id: string,
    password: string,
    email: string,
    input: {
      email: string;
      first_name: string;
      password: string;
      organization: string;
    },
  ) {
    const row = {
      tenant_id,
      password,
      email,
      first_name: input.first_name,
      role: 'owner',
      verified: false,
    } as OperationDataType<'authusers', 'insert'>;
    try {
      const user = await this.getRepo().add({ row }, trx);
      if (!user) throw new InternalError('Something went wrong, please try again');
      return user;
    } catch (err) {
      throw new InternalError('Something went wrong, please try again', undefined, { cause: err });
    }
  }

  /**
   * Tell pplCRM ops that a workspace is waiting to be let into the beta.
   *
   * Goes to the ops inbox, not to a tenant, so it carries no `tenant_id` and is classified
   * 'account': it must never be withheld by the audience send-guard, and a bounce on our own
   * inbox must not be attributed to (and pause) the tenant it happens to be about.
   *
   * Everything interpolated here — org name, first name, email — is attacker-chosen, so it is
   * escaped. The data region is not (it comes from our own label table, keyed by a validated
   * enum) but is escaped alongside them so nobody has to work out which is which. The one link
   * is GET-only and merely renders the decision page; approving is a POST from that page, so a
   * mail scanner prefetching the link cannot approve anyone.
   *
   * A stated region also goes in the SUBJECT line, so the signups needing a conversation
   * before approval are visible in the inbox list without opening each mail. Signups with no
   * residency requirement — which will be most of them — get the subject they always had.
   */
  public async enqueueTenantApprovalRequest(
    trx: Transaction<Models>,
    opts: {
      tenant_id: string;
      token: string;
      organization: string;
      first_name: string;
      email: string;
      data_region: DataRegionChoice;
    },
  ) {
    const reviewUrl = `${env.apiUrl}/api/tenant-approval/${opts.token}`;

    // Three things ops has to know, and a bare region label states none of them:
    //   1. what was asked for,
    //   2. whether that region exists yet (only Canada does),
    //   3. that naming a region requires the Movement plan, while every signup starts on Free.
    // "European Union" on its own would read as a statement that the workspace IS in the EU,
    // which is the one thing that is not true.
    const regionLabel = DATA_REGION_CHOICE_LABELS[opts.data_region];
    const stated = hasRegionPreference(opts.data_region);
    const pending = isChoicePendingRegion(opts.data_region);
    const actualLabel = DATA_REGION_CHOICE_LABELS[hostingRegionFor(opts.data_region)];
    const minPlanName = PLANS_BY_KEY[DATA_RESIDENCY_MIN_PLAN].name;

    const regionPlain = !stated
      ? `${regionLabel} (no requirement) — stored in ${actualLabel}`
      : pending
        ? `${regionLabel} — NOT AVAILABLE YET, created in ${actualLabel}. Needs the ${minPlanName} plan; this signup starts on Free.`
        : `${regionLabel} — available. Needs the ${minPlanName} plan; this signup starts on Free.`;
    const subjectSuffix = stated ? ` — asked for ${regionLabel}` : '';

    await this.mailService.enqueueMail(
      {
        to: env.opsAlertEmail ?? env.postmarkFromEmail,
        audience: 'account',
        ...signupToReviewEmail({
          organization: opts.organization,
          firstName: opts.first_name,
          email: opts.email,
          region: regionPlain,
          subjectSuffix,
          tenantId: opts.tenant_id,
          reviewUrl,
        }),
      },
      trx,
    );
  }

  private async updateTenantWithAdmin(
    trx: Transaction<Models>,
    tenant_id: string,
    admin_id: string,
    createdby_id: string,
  ) {
    const row = { admin_id, createdby_id } as OperationDataType<'tenants', 'update'>;
    const id = tenant_id as GetOperandType<'tenants', 'update', Keys<TablesOperationMap['tenants']['update']>>;
    await this.tenants.update({ id, tenant_id, row }, trx);
  }
}
