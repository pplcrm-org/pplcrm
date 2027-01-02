import {
  FormSubmissionPayloadObj,
  ONLINE_DONATION_MAX_CENTS,
  ONLINE_DONATION_MIN_CENTS,
  contactFieldInput,
  donationAmountPattern,
  onlineDonationAmountMessage,
  onlineDonationLimitsLabel,
  type WorkspaceCurrency,
} from '../../../../../../../libs/common/src';
import { html, trustedHtml, type TrustedHtml } from '../../../lib/html-escape';
import { renderPublicMessage, renderPublicPage } from '../../../lib/public-page-shell';
import { splitTurnstileToken, turnstileSiteKey } from '../../../lib/turnstile';

/** The donation page and the pages around it: the security check, the thank-you page and the refusals. */

const PAGE_SCRIPT = '/api/forms/donation-page.js';
const CONTINUE_TO_PAYMENT = 'Continue to payment';

/** A donation form always collects these, whatever its stored field list says. */
const ALWAYS_REQUIRED = ['first_name', 'last_name', 'email', 'street1', 'city', 'state', 'zip', 'country'];

const LABELS: Record<string, string> = {
  first_name: 'First name',
  last_name: 'Last name',
  email: 'Email address',
  street1: 'Street address',
  city: 'City',
  country: 'Country',
  state: 'State / province',
  zip: 'Zip / postal code',
  mobile: 'Phone number',
  notes: 'Message',
};

/** The part every donation page shares. The script finds its elements by these ids. */
function donationPage(page: {
  title: string;
  orgName: string | null;
  intro: TrustedHtml;
  submitAction: string;
  fields: TrustedHtml;
  /** A private preview of a draft: the page looks the same, runs no script and cannot be sent. */
  preview?: boolean;
}): string {
  const siteKey = turnstileSiteKey();
  const securityCheck = page.preview
    ? ''
    : siteKey
      ? html`<div class="field">
          <div id="security-check" data-sitekey="${siteKey}"></div>
          <p id="security-check-status" class="hint" role="status"></p>
          <noscript
            ><p class="error">
              This form needs JavaScript for a security check. Turn on JavaScript, then reload the page.
            </p></noscript
          >
        </div>`
      : '';
  return renderPublicPage({
    title: page.title,
    orgName: page.orgName,
    scriptSrc: page.preview ? undefined : PAGE_SCRIPT,
    body: html`${
        page.preview
          ? html`<p class="notice" role="status" data-preview>
              <strong>Private preview.</strong> Only people with this link can see this page. It is not published yet,
              so it takes no gifts.
            </p>`
          : ''
      }
      <h1>${page.title}</h1>
      ${page.intro}
      <form id="donation-form" action="${page.submitAction}" method="POST">
        <!-- Left empty by people. Programs that fill in every field are refused. -->
        <input type="text" name="_hp" class="hp-field" tabindex="-1" autocomplete="off" />
        ${page.fields} ${securityCheck}
        <p id="form-error" class="error" role="alert"></p>
        <button type="submit" id="donation-submit" class="wide" ${page.preview ? html`disabled` : ''}>
          ${CONTINUE_TO_PAYMENT}
        </button>
      </form>`,
  });
}

/** One question of the form. The label says when an answer may be left out. */
function field(name: string, required: boolean, control: (requiredAttribute: TrustedHtml) => TrustedHtml): TrustedHtml {
  return html`<div class="field">
    <label for="${name}">${LABELS[name] ?? name}${required ? '' : ' (optional)'}</label>
    ${control(trustedHtml(required ? 'required' : ''))}
  </div>`;
}

function contactInput(name: string): (requiredAttribute: TrustedHtml) => TrustedHtml {
  const { type, autocomplete } = contactFieldInput(name);
  const autofill = autocomplete ? html`autocomplete="${autocomplete}"` : '';
  return (required) => html`<input type="${type}" ${autofill} id="${name}" name="${name}" ${required} />`;
}

export interface DonationFormPage {
  orgName: string | null;
  submitAction: string;
  name: string;
  description: string;
  /** Stored field names; `name:required` marks one the form asks everybody for. */
  fields: readonly string[];
  monthly: boolean;
  currency: WorkspaceCurrency;
  countries: readonly { code: string; name: string }[];
  /** The donor pressed "back" on the payment page. */
  paymentCancelled: boolean;
  /** Shown through the private preview link of a draft: it takes no gifts. */
  preview?: boolean;
}

export function renderDonationForm(form: DonationFormPage): string {
  const { currency, monthly } = form;
  const isRequired = (name: string): boolean =>
    ALWAYS_REQUIRED.includes(name) || form.fields.includes(`${name}:required`);
  const ask = (name: string, control: (requiredAttribute: TrustedHtml) => TrustedHtml): TrustedHtml | '' =>
    isRequired(name) || form.fields.includes(name) ? field(name, isRequired(name), control) : '';

  const amount = html`<div class="field">
    <label for="amount">${monthly ? 'Monthly amount' : 'Donation amount'} (${currency})</label>
    <input
      type="text"
      inputmode="decimal"
      autocomplete="off"
      id="amount"
      name="${monthly ? 'monthly_amount' : 'amount'}"
      required
      aria-describedby="amount-hint amount-error"
      data-pattern="${donationAmountPattern(currency)}"
      data-min-cents="${ONLINE_DONATION_MIN_CENTS}"
      data-max-cents="${ONLINE_DONATION_MAX_CENTS}"
      data-message="${onlineDonationAmountMessage(currency)}"
    />
    <p id="amount-hint" class="hint">
      Give ${onlineDonationLimitsLabel(currency)}.${monthly ? ' You will be charged this amount every month.' : ''}
    </p>
    <p id="amount-error" class="error" role="alert"></p>
  </div>`;
  const country = (required: TrustedHtml): TrustedHtml =>
    html`<select id="country" name="country" autocomplete="country" ${required}>
      ${form.countries.map((c) => html`<option value="${c.code}">${c.name}</option>`)}
    </select>`;

  const cancelled = form.paymentCancelled
    ? html`<p class="notice" role="status">
        The payment was cancelled and you were not charged. To give, fill in the form again.
      </p>`
    : '';
  return donationPage({
    title: form.name,
    orgName: form.orgName,
    intro: html`${cancelled}${form.description ? html`<p>${form.description}</p>` : ''}${form.orgName ? html`<p>Your donation goes to <strong>${form.orgName}</strong>.</p>` : ''}`,
    submitAction: form.submitAction,
    preview: form.preview,
    fields: html`${amount} ${ask('first_name', contactInput('first_name'))}
    ${ask('last_name', contactInput('last_name'))} ${ask('email', contactInput('email'))}
    ${ask('street1', contactInput('street1'))} ${ask('city', contactInput('city'))} ${ask('country', country)}
    ${ask('state', contactInput('state'))} ${ask('zip', contactInput('zip'))} ${ask('mobile', contactInput('mobile'))}
    ${ask('notes', (required) => html`<textarea id="notes" name="notes" ${required}></textarea>`)}`,
  });
}

/**
 * Shown when a donation form on an organization's own website posts here. Cloudflare's check works
 * only on our own hostnames, so it cannot be part of that form. This page carries the donor's answers,
 * runs the check and submits them again.
 */
export function renderSecurityCheck(submitAction: string, body: unknown, orgName: string | null): string {
  const parsed = FormSubmissionPayloadObj.safeParse(splitTurnstileToken(body).answers);
  const answers = Object.entries(parsed.success ? parsed.data : {}).filter(([name]) => name !== '_hp');
  return donationPage({
    title: 'One more step',
    orgName,
    intro: html`<p>
      Complete the security check, then continue to payment. Your donation has not been submitted yet and you have not
      been charged.
    </p>`,
    submitAction,
    fields: html`${answers.map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}" />`)}`,
  });
}

export interface DonationThanks {
  orgName: string | null;
  /** What was paid, already formatted. Null when we cannot be sure. */
  amount: string | null;
  monthly: boolean;
  /** Whether this organization can send the donor a receipt by email now. */
  receiptByEmail: boolean;
  /** The page where a donor asks for their private giving link. It shows nothing about anybody. */
  givingPageUrl: string | null;
}

export function renderDonationThanks(thanks: DonationThanks): string {
  const { orgName, amount, monthly } = thanks;
  const gift = `${monthly ? 'monthly gift' : 'gift'}${amount ? ` of ${amount}` : ''}`;
  return renderPublicMessage({
    heading: 'Thank you!',
    outcome: 'done',
    orgName,
    paragraphs: [
      orgName ? html`Thank you for your ${gift} to <strong>${orgName}</strong>.` : `Thank you for your ${gift}.`,
      thanks.receiptByEmail ? 'We will email you a receipt.' : null,
      thanks.givingPageUrl
        ? monthly
          ? 'On your giving page you can see your gifts, change your card or stop your monthly gift. We email you a private link to it.'
          : 'On your giving page you can see your gifts and receipts. We email you a private link to it.'
        : null,
    ],
    links: thanks.givingPageUrl ? [{ label: 'Get the link to my giving page', href: thanks.givingPageUrl }] : [],
  });
}

/** After a form that is not a donation, when the organization saved no page of its own. */
export function renderSubmissionThanks(orgName: string | null): string {
  return renderPublicMessage({
    heading: 'Thank you!',
    outcome: 'done',
    orgName,
    paragraphs: [
      orgName ? html`<strong>${orgName}</strong> received your answers.` : 'Your answers were received.',
      'You can close this page.',
    ],
  });
}

/** A link to a form that does not exist, is not published or was archived. */
export function renderFormNotAvailable(orgName: string | null): string {
  return renderPublicMessage({
    heading: 'This page is not available',
    orgName,
    paragraphs: [
      'The link may be wrong, or the page may have been taken down.',
      orgName ? `Ask ${orgName} for the right link.` : 'Ask the organization that gave you the link for the right one.',
    ],
  });
}
