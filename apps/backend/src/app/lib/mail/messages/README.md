# Transactional email copy

Every email pplCRM sends (apart from newsletters and automations) is a function in this folder. It takes facts and
returns the subject, the preview line, the text and the HTML. Call sites only add who it goes to:

```ts
await mailService.enqueueMail(
  { to: user.email, tenant_id, ...taskAssignedEmail({ firstName, assignedBy, task, description }) },
  trx,
);
```

| File            | Readers                                                               |
| --------------- | --------------------------------------------------------------------- |
| `account.ts`    | One person, about their own sign-in                                   |
| `workspace.ts`  | Owners and admins, about the plan, payments and closing a workspace   |
| `staff.ts`      | People who work in a workspace, about something that needs them       |
| `supporter.ts`  | Volunteers, guests, donors, subscribers. Send with `fromOrganization` |
| `operations.ts` | The operators of pplCRM                                               |

## Before you add one

Ask what the reader will do, or stop worrying about, because of it. If the answer is nothing, or they already saw it
on the screen, don't send it.

## Writing it

1. **Subject: the news itself**, with the detail that tells it apart. "Your pplCRM receipt for $55.37", not "Payment
   notification". No codes or other secrets: subjects are logged.
2. **First sentence: what happened, and who did it.** It is also the preview line, so it must not repeat the subject
   if you can help it. Pass `preheader` when something else is more useful there, such as the time of an event.
3. **One button**, named after what happens: "Choose a new password". Never "Click here".
4. **Then what the reader would ask next.** How long does the link work? What if it wasn't me? What stops working?
   Say what really happens in the code. Don't threaten and don't promise.
5. **Leave out what is empty.** `details()` drops rows with no value. Never print "None", "N/A" or "TBD".
6. **Talk like a colleague.** Contractions, short sentences, "you" and "we". No dashes to join sentences, no "please be
   advised", "kindly", "successfully", "in order to" or "to ensure". No table names, statuses or product jargon.
7. **Use the words on the screen**: workspace, Editor, monthly gift, giving page. Canadian spelling.
8. **Supporters don't know pplCRM.** Their email is from the organization, and never mentions our product in the body.

The footer already says how to get help, so don't add "contact support".

## Looking at it

Build the parts with the blocks in `../email-content.ts`; don't write HTML in a message. The colours come from
`../email-theme.ts`, which a test compares with the app's theme.
