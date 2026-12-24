# G1 Accounts, sign-in and sessions

Audited version: 6cc9539ea. Additional investigator G1.

## 1. Scope and method

Scope: sign-up, email verification, workspace approval, passwords, the emailed sign-in code, passkeys, session renewal, the session list, pause, deletion and restoration of a workspace, staff administration (invite, resend, role, campaign, deactivate, reactivate, delete), the last-owner rule, change of email address, and the frontend pages and services for these.

Method:

- Read the backend services, repositories, router and middleware, and the frontend guards, token service, renewal link and user pages. Section 5 gives the depth for each area.
- For each state an account can be in, checked which checks read `role` and `verified` directly. Three findings come from one state: an unconfirmed change of one's own email address, which sets `verified = false` and `role = 'viewer'` and keeps the real values in `previous_email` and `previous_role`.
- For each action with more than one step: what happens after a failure between the steps, on a repeat, and with two tabs.
- Wrote three spec files with 16 tests: 10 fail today because they assert the correct behaviour, and 6 are controls that pass.
  - `apps/backend/src/app/modules/auth/account-admin.auditG1.spec.ts` (6 fail, 3 pass)
  - `apps/backend/src/app/modules/auth/router-limits.auditG1.spec.ts` (3 fail, 2 pass)
  - `apps/frontend/src/app/auth/email-change-lockout.auditG1.spec.ts` (1 fails, 1 passes)

Eight findings: five P2 and three P3. No P0 or P1.

## 2. Business invariants checked

| Invariant                                                                         | Where enforced                                             | Result                                                                                      |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| An Admin cannot delete, deactivate or demote an Owner                             | `user-admin.service.ts`, `profile.service.ts` `updateUser` | Demotion holds. Delete and deactivate fail while the Owner's email change is pending (G1-1) |
| A workspace always has an Owner                                                   | `ensureAtLeastOneOwner`, `lockForStaffChange`              | Holds, also when two owners leave together                                                  |
| Only an account that was never activated can be invited again                     | `adminResendInvite` checks `verified`                      | Fails for a pending email change (G1-4)                                                     |
| A person who changes their own address can undo it                                | `cancelEmailChange`, "Undo change" on the profile page     | Server holds. The page cannot be reached after a reload (G1-2)                              |
| The assigned campaign shown is the campaign the server enforces                   | `authusers.campaign_id`, `campaign-pin.ts`                 | Enforcement holds. The Users list and the inbox owner menu show the wrong one (G1-3)        |
| One person's correct sign-in does not depend on colleagues                        | `trpc.router.ts` limits                                    | Fails behind one shared address (G1-5)                                                      |
| "Signed out" means this browser cannot resume the session                         | `auth-service.ts`, `trpc.router.ts` `signOut`              | Holds for no answer. Fails for an error answer (G1-6)                                       |
| One sign-in is one session; sign-out ends it                                      | `session.service.ts` `renewAuthToken`                      | Fails when two tabs renew together (G1-7)                                                   |
| A reported failure means the change was not made                                  | `lifecycle.service.ts`                                     | Fails when only the confirmation email fails (G1-8)                                         |
| Deactivation, deletion and password reset end all sessions, also during a renewal | `createTokens` row lock, `existsById`                      | Holds                                                                                       |
| Role and campaign changes apply to a signed-in user at the next call              | `isAuthed` reads the database for every call               | Holds                                                                                       |
| A sign-in code or reset code works once and expires                               | `verification.service.ts`, `session.service.ts`            | Holds                                                                                       |
| No session before the workspace is approved                                       | password, code, passkey and renewal paths                  | Holds                                                                                       |

## 3. Findings

### G1-1. An Admin can delete or deactivate an Owner whose email change is not confirmed yet, and can become Owner as a result

- **Severity:** P2. **Status:** reproduced. **Previously known:** no.
- **Where:** `apps/backend/src/app/modules/auth/services/user-admin.service.ts:49` (deactivate), `:287` (delete); same check at `:111`, `:171`, `:235`; promotion at `:390`; `apps/frontend/src/app/experiences/users/ui/user-view.ts:137`.
- **What happens:** These checks refuse an Admin only if the target's `role` is `owner`. While an Owner confirms a new address, `role` is `viewer` and `previous_role` is `owner`, so the checks pass. The page also offers the buttons, because it uses the same comparison. If this was the only Owner, `ensureAtLeastOneOwner` then makes another account Owner; in the test it is the Admin who did it. Deletion removes the Owner's name, address, password and passkeys and cannot be undone.
- **Trigger:** An Owner changes their own email address. Before they confirm it, an Admin opens that user, who is shown as an invited Viewer, and picks Delete or Deactivate.
- **Evidence:** `updateUser` has the missing check for a role change, with the comment "While an owner confirms a new email address their role reads 'viewer'" (`profile.service.ts:326`). `adminDeactivateUser` reads `previous_role` at line 70, but only to choose a new Owner after the deactivation.
- **Attempts to disprove:** `lockForStaffChange` reads both accounts again but does not check `previous_role`. The control tests show that the same Admin is refused for an Owner without a pending change, and is refused when demoting the Owner with one.
- **Reproduction:** `account-admin.auditG1.spec.ts`, "an admin cannot delete that owner" and "an admin cannot deactivate that owner".
  - `AssertionError: expected { outcome: 'deleted', …(2) } to deeply equal { outcome: 'refused', …(2) }`
  - `AssertionError: expected { outcome: 'deactivated', …(1) } to deeply equal { outcome: 'refused', admin: 'admin' }`
- **Suggested regression test:** These two tests, plus the same for reactivate, resend invite and password reset.
- **Direction of repair:** One helper for the effective role (`previous_role` while `previous_email` is set, otherwise `role`), used by all five checks and returned to the user pages.

### G1-2. After changing their own email address, a user is locked out by a page reload until the new address is confirmed

- **Severity:** P2. **Status:** reproduced (guard); the server parts are code-confirmed. **Previously known:** no.
- **Where:** `apps/frontend/src/app/auth/auth-guard.ts:20`, `apps/frontend/src/app/auth/signin-page/signin-page.html:118`, `apps/frontend/src/app/experiences/profile/profile-page.html:82`, `apps/backend/src/app/modules/auth/services/session.service.ts:193`, `apps/backend/src/app/modules/auth/services/profile.service.ts:103`.
- **What happens:** Directly after the change the user can go on in the open tab as a Viewer, and the profile page offers "Undo change". The guard runs when the application shell is opened. It sends every user with `email_verified = false` to the sign-in page, so a reload or a new tab ends access. That page only offers to resend the email to the new address. With a mistyped address there is no way back: sign-in with the old address finds no account, sign-in with the new address is refused as not verified, a password reset for the old address sends nothing, and an Admin may not correct the address of a verified account. A sole Owner has nobody else to ask in the workspace.
- **Trigger:** Change your own email address, with or without a typing mistake, and reload the page before confirming.
- **Evidence:** The profile page says "You will not be able to make changes until verified" and has the button. The server lets a Viewer call `cancelEmailChange` (`trpc.ts` `VIEWER_ALLOWED_MUTATIONS`). The Help Center says "Some features stay limited until your address is confirmed" (`administration.ts:57`). All three expect the user to be inside the application.
- **Attempts to disprove:** An older design (commit 8829e27ed) signed the user out on purpose after an email change. It was replaced: `isAuthed` no longer refuses unverified users, and nothing sets the `emailChanged` parameter that the sign-in page still reads. If the lockout is still wanted, the undo button and the Help text are wrong instead. In-tab navigation does keep working, so the lockout starts only with a reload, a new tab or a restart. The user's own session is still valid, but no page uses it to offer the undo action.
- **Reproduction:** `email-change-lockout.auditG1.spec.ts`, "a signed-in user with a pending email change can still open the app". The test user has `previous_email`, which the server does not return from `currentUser` today.
  - `AssertionError: expected "vi.fn()" to not be called at all, but actually been called 1 times` (call: `/signin?verificationPending=true&email=mistyped%40example.com`)
- **Suggested regression test:** This test, plus a server test that `currentUser` reports the pending change.
- **Direction of repair:** Return the pending change from `currentUser` and let the guard pass such a user. Alternatively, offer "Undo change" on the sign-in page while the session is valid.

### G1-3. The Users list and the inbox owner menu always treat a member as assigned to the Office

- **Severity:** P2. **Status:** reproduced (missing field); the screen effects are code-confirmed. **Previously known:** no.
- **Where:** `apps/backend/src/app/modules/auth/repositories/authusers.repo.ts:185` (the column is selected at `:138`); `apps/frontend/src/app/experiences/users/ui/users-page.ts:260`, `:332`; `users-page.html:104`; `apps/frontend/src/app/experiences/emails/ui/email-assign/email-assign.ts:92`; `apps/backend/src/app/modules/emails/controller.ts:193`.
- **What happens:** The query selects `campaign_id`, but the code that builds each row leaves it out. Everyone therefore arrives with no campaign.
  - Users list: the campaign menu shows Office for every Editor and Viewer after each load. Choosing Office for a member of an election campaign does nothing and shows no message, because the page compares with the empty value and returns.
  - Inbox owner menu: in an election campaign, that campaign's own Editors are missing, including the person using the menu. In the Office, Editors of an election campaign are offered, and the server then refuses them with "This person can't open the campaign this email belongs to."
- **Trigger:** Assign an Editor to an election campaign, then load the Users list or open an email in that campaign.
- **Evidence:** The row mapping has 13 fields and no `campaign_id`. Both `getAllUsers` and `getUsersList` use it.
- **Attempts to disprove:** The control test shows that `getUserById` returns the campaign, so saving works. The user's own page is therefore correct and is a way to move a member back to the Office. Access itself is not affected: `isAuthed` reads the column from the database.
- **Reproduction:** `account-admin.auditG1.spec.ts`, "the Users list and the pickers return the assigned campaign".
  - `AssertionError: expected { list: null, pickers: null } to deeply equal { list: '632204353', …(1) }` (the id is random)
- **Suggested regression test:** This test.
- **Direction of repair:** Add `campaign_id` to the row mapping, and give the mapped row an explicit type so that a missing field is a compile error.

### G1-4. "Resend invite" replaces the password of an existing user who is only confirming a new email address

- **Severity:** P2. **Status:** reproduced. **Previously known:** no.
- **Where:** `apps/backend/src/app/modules/auth/services/user-admin.service.ts:174`; `apps/frontend/src/app/experiences/users/ui/user-view.ts:131`, `:265`; `apps/frontend/src/app/experiences/users/user-status.ts:27`.
- **What happens:** The server treats every unverified account as never activated. For a user with a pending email change, the page says "Invite sent. Hasn't signed in yet" and offers "Resend invite". The action replaces the user's password with a temporary one and sends that password and an activation link to the new address, which nobody has confirmed. If the address was mistyped, a stranger receives both and can take over the account.
- **Trigger:** A member changes their own email address. An Admin sees the status "Invited" and presses "Resend invite".
- **Evidence:** The only state checks are `verified` and `deactivated_at`; `previous_email` is not read. Setting a password with the emailed code also confirms a pending address (`verification.service.ts:127`).
- **Attempts to disprove:** Looked for a check in the router, the service and the page; there is none. The Admin acts in good faith, because both screens describe the account as a new invitation.
- **Reproduction:** `account-admin.auditG1.spec.ts`, "Resend invite is refused for a user who only waits to confirm a changed email".
  - `AssertionError: expected { outcome: 'invited', …(2) } to deeply equal { outcome: 'refused', …(2) }` (the old password no longer works; one temporary password was sent)
- **Suggested regression test:** This test.
- **Direction of repair:** Refuse when `previous_email` is set, and show "Confirming new email" instead of "Invited".

### G1-5. Correct sign-ins of colleagues behind one office address use up a shared limit

- **Severity:** P2. **Status:** reproduced. **Previously known:** no. The same problem was repaired for session renewal (NET-1) but not here.
- **Where:** `apps/backend/src/app/modules/auth/trpc.router.ts:138` (code, 5 in 15 minutes), `:123` (password, 10), `:410` (passkey, 10).
- **What happens:** The limits count every attempt per network address, also the successful ones. With "Require MFA for all users", the sixth person in an office who enters a correct code within the same 15 minutes is refused. A code is valid for five minutes, so it can expire before the limit ends. The eleventh person with a correct password is refused in the same way.
- **Trigger:** Six people behind one internet connection sign in from new devices within one 15-minute window, for example at the start of a canvass or on a training day.
- **Evidence:** `checkSharedRateLimit` runs before the controller and nothing gives the count back after a success. Failed attempts already have their own limit per account (`signin-attempts.ts`).
- **Attempts to disprove:** Looked in the earlier reviews for a decision to accept this and found none for sign-in. The windows are fixed, so the wait is at most 15 minutes. Production sets the client address from the proxy, so different offices do not share a limit.
- **Reproduction:** `router-limits.auditG1.spec.ts`, "a sixth person behind the same address can confirm a correct code" and "an eleventh person behind the same address can sign in with a correct password". The controller is replaced, so the test covers the router and the real limiter.
  - `AssertionError: expected [ 'ok', 'ok', 'ok', 'ok', 'ok', …(1) ] to deeply equal [ 'ok', 'ok', 'ok', 'ok', 'ok', 'ok' ]` (the sixth is `TOO_MANY_REQUESTS`)
  - `AssertionError: expected [ 'ok', 'ok', 'ok', 'ok', 'ok', …(6) ] to deeply equal [ 'ok', 'ok', 'ok', 'ok', 'ok', …(6) ]` (the eleventh is `TOO_MANY_REQUESTS`)
- **Suggested regression test:** These two tests, plus one that failed attempts from one address are still limited.
- **Direction of repair:** Count only failures per address, as the renewal limit does, and keep the limit per account.

### G1-6. A sign-out that the server answers with an error is shown as complete, but the session stays usable

- **Severity:** P3, because the trigger is rare. **Status:** reproduced (server); the client part is code-confirmed. **Previously known:** no. The case without any answer was repaired earlier (REVIEW2 finding 8).
- **Where:** `apps/backend/src/app/modules/auth/trpc.router.ts:240`, `apps/backend/src/trpc.ts:287`, `apps/frontend/src/app/auth/auth-service.ts:345`.
- **What happens:** The client treats an error answer as signed out. Its comment says that the server clears the cookie before running the handler. The cookie is in fact cleared inside the handler, after the `isAuthed` step. If that step fails (a database error, or more than 900 calls in a minute), the cookie and the session stay. The client removes its unfinished sign-out mark and shows the sign-in page. A later page load renews the session and the user is signed in again.
- **Trigger:** Press "Sign out" while the database refuses a query, for example during a restart. Reopen the application afterwards on the same computer.
- **Evidence:** Order of `authProcedure` and `clearRefreshCookie` in the router; `requestSignOut` returns `ok` for every answered error.
- **Attempts to disprove:** The first load after sign-out does not renew, because the reason for the session end is stored for one load. The next load does. An `UNAUTHORIZED` answer is harmless, because the client renews and repeats the call or the session has ended.
- **Reproduction:** `router-limits.auditG1.spec.ts`, "a sign-out that ends in a server error still clears the refresh cookie, as the client assumes".
  - `AssertionError: expected { …(2) } to deeply equal { …(2) }` (`cookieCleared` expected `true`, received `false`)
- **Suggested regression test:** This test, plus a client test that an `INTERNAL_SERVER_ERROR` answer keeps the unfinished sign-out mark.
- **Direction of repair:** Clear the cookie in a step before `isAuthed`, and keep the mark in the client unless the server reported success or `UNAUTHORIZED`.

### G1-7. Two tabs that renew at the same moment leave a second session that no tab uses

- **Severity:** P3. **Status:** reproduced. **Previously known:** yes, in part. REVIEW2.md line 284 describes the second session as a token-reuse problem. The effects on the session list and on sign-out, below, are not described there.
- **Where:** `apps/backend/src/app/modules/auth/services/session.service.ts:118` to `:149`.
- **What happens:** Both renewals are accepted, which is intended, and each creates its own session. The browser keeps one cookie. The other session stays active for up to 24 hours or 30 days. "Where you're signed in" shows it as another device, sign-out does not end it, and the check for a new device continues to accept its network address.
- **Trigger:** Two open tabs renew with the same cookie within 60 seconds, for example after the computer wakes up.
- **Evidence:** In the 60-second reuse path nothing links the new session to the one that was already created from the same cookie.
- **Attempts to disprove:** The tabs share new tokens with each other, which makes this less frequent but does not prevent two requests that are already under way. The nightly clean-up removes only expired sessions.
- **Reproduction:** `account-admin.auditG1.spec.ts`, "two tabs that renew with one cookie do not leave a session that no browser holds".
  - `AssertionError: expected { listed: 2, activeAfterSignOut: 1 } to deeply equal { listed: 1, activeAfterSignOut: +0 }`
- **Suggested regression test:** This test.
- **Direction of repair:** Give sessions made from one sign-in a common family id. List a family once and end the whole family on sign-out.

### G1-8. Pausing, resuming or keeping a workspace is reported as failed when only the confirmation email failed

- **Severity:** P3. **Status:** reproduced for the cancel link; code-confirmed for the others. **Previously known:** no.
- **Where:** `apps/backend/src/app/modules/auth/services/lifecycle.service.ts:79`, `:135`, `:206`, `:245`; `session.service.ts:324`.
- **What happens:** The change is committed first. The email is then sent directly and its failure is returned to the user. A person who cancels a workspace deletion sees an error although the deletion is cancelled. If they repeat it, they read "No deletion is pending for this account."
- **Trigger:** The mail service does not answer while a workspace is paused, resumed or kept.
- **Evidence:** `scheduleTenantDeletion` and the account actions in the same file queue the email inside the transaction (`:39`, `:277`, `:374`).
- **Attempts to disprove:** Checked that `sendMail` throws after a failed send and that no caller catches the error.
- **Reproduction:** `account-admin.auditG1.spec.ts`, "cancelling a workspace deletion does not report a failure when only the email failed".
  - `AssertionError: expected { …(2) } to deeply equal { first: 'ok', second: Any<String> }` (first: "Failed to send transactional email"; the deletion date in the database is empty)
- **Suggested regression test:** This test, and the same for pause and resume.
- **Direction of repair:** Use `enqueueMail` inside the transaction in all five places.

## 4. Rejected suspicions

| Suspicion                                                                                                                | Reason for rejection                                                                            |
| ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| The seat count ignores `deleted_at`                                                                                      | Deleted users also have `deactivated_at` set                                                    |
| A sole Owner can schedule their own account for deletion when all others are only invited                                | No screen calls `scheduleAccountDeletion`, and an invited person can still activate the account |
| A lost renewal answer ends the session after 60 seconds                                                                  | Documented limit of the reuse period                                                            |
| A wrong clock on the user's computer breaks sessions                                                                     | It causes extra renewals only; the server decides validity                                      |
| Passkey challenges in memory fail with several servers                                                                   | Production runs at most one copy                                                                |
| Deactivation, password reset or deletion can race with a renewal; two Owners can leave together; codes can be used twice | Repaired, and covered by `account-races.spec.ts` and `verify-2fa-attempts.spec.ts`              |
| A password reset code replaces a verification code                                                                       | A reset also verifies the account and confirms the pending address                              |
| Two sign-ups with one address or web name at the same moment                                                             | The database refuses the second; a retry works. Only the message is generic                     |
| Another tab signs in as a different user                                                                                 | The other tab ends its session; this is intended                                                |
| The daily deletion can run against a cancelled deletion                                                                  | The job checks again inside its transaction                                                     |
| `getUserById` lets a Viewer read other staff                                                                             | The staff list is open to all staff                                                             |
| Undoing an email change fails if another account took the old address                                                    | True, with a generic error, but needs a very rare order of events                               |

Not repeated here because they are already in the findings list: A04-14, A05-6, A07-2, A09-6, A14-10.

## 5. Coverage ledger

| Area                                                                                                                     | Depth        | Note                           |
| ------------------------------------------------------------------------------------------------------------------------ | ------------ | ------------------------------ |
| Backend auth services (session, sign-up, verification, lifecycle, user-admin, profile)                                   | full read    |                                |
| Auth router, cookie, tokens, reauthentication, passkeys, repositories, approval route                                    | full read    |                                |
| `auth/controller.ts`                                                                                                     | skimmed      | It only passes calls on        |
| `onboarding-seed.ts`                                                                                                     | not examined | Demo content                   |
| `modules/users`, `modules/userprofiles`                                                                                  | full read    |                                |
| `trpc.ts`, `context.ts`, `campaign-pin.ts`, `tombstone-user.ts`, `signin-attempts.ts`, rate limiters, passkey challenges | full read    |                                |
| Deletion jobs                                                                                                            | full read    |                                |
| Transactional mail service                                                                                               | partial      | Send and queue paths           |
| Inbox assignment (backend)                                                                                               | partial      | Only the check of the assignee |
| Frontend guards, auth service, token service, renewal link, session end                                                  | full read    |                                |
| Sign-in, verify, reset, new password, cancel deletion, resume pages                                                      | full read    |                                |
| Sign-up page                                                                                                             | partial      | First 330 lines                |
| Users list, user page, invite dialog, session settings, account settings, inbox owner menu                               | full read    | Templates in part              |
| Profile page                                                                                                             | partial      | Code read; template in part    |
| Passkey settings, bot check, personal settings dialog                                                                    | skimmed      |                                |

## 6. Not examined and limits

- No browser was used. The screen effects of G1-2, G1-3 and G1-4 were read from the code; only the guard and the server were run.
- In `router-limits.auditG1.spec.ts` the controller, and for sign-out also the database, are replaced. The limits run against the test database. They use fixed 15-minute windows, so the two limit tests can pass by chance if a window ends during the test.
- The network address in production depends on the proxy configuration, which was read and not tested.
- Real passkey devices and real mail delivery were not used.
- Volunteer sessions of the companion application and the public form pages belong to other investigators.
