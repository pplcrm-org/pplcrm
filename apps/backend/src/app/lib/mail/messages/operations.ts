import { composeEmail, report, type EmailContent } from '../email-content';

/** Email to the operators of pplCRM, never to customers: facts to act on, in the order they were found. */
export function operationsReport(input: { subject: string; body: string }): EmailContent {
  return composeEmail({ subject: input.subject, preheader: '', body: [report(input.body)] });
}
