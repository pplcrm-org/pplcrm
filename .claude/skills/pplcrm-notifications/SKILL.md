---
name: pplcrm-notifications
description: How user-facing notifications work (in-app bell + email pairs behind per-user preferences) and every file you must touch when adding a new notification type. USE WHEN adding/changing a notification, adding a NotificationPreferencesObj key, or when a notification is sent but not received. EXAMPLES 'notify the assignee when X', 'add a notification preference toggle', 'the bell never shows my notification'.
---

# Notifications (in-app bell + email)

Every user-facing notification comes as a **pair**: an email (via
`TransactionalEmailService.sendMail`, or `enqueueMail` inside a transaction) and an
in-app bell entry (`NotificationsRepo.pushNotification` → `notifications` table →
navbar bell, 60s poll). Each half is gated by its own per-user preference:
`<key>` (email) and `<key>_in_app`, both default **true** (opt-out) via
`notificationEnabled(profile_preferences, key)` from `lib/profile-preferences.ts`.

**One key bends that rule:** `companion_approval_sms` is a standalone **third channel**
(text message) with no `_in_app` twin. It is still opt-out (`default(true)`, read with the
same `notificationEnabled()`), because the failure it prevents — an unapproved volunteer
standing at a door unable to work while nobody notices — is worse than the interruption a
text causes. Its email and bell halves are unconditional (see
`notifyAdminsOfPendingVolunteer`), which is why the matrix leaves those two cells **empty**
rather than showing toggles that would govern nothing. An admin with no `profiles.mobile`
is never texted, so the practical blast radius is people who deliberately added a number.

## Canonical sender pattern

See `modules/tasks/controller.ts` (`task_assigned`) or `modules/emails/controller.ts`
(`email_assigned`):

1. **Look the recipient up with `findUserToNotify(db, tenantId, userId)`** from
   `lib/tenant-members.ts`. Never hand-write a `selectFrom('authusers')` for this. It returns
   address, first name and `profile_preferences`, tenant-scoped, and returns `undefined` for a
   **deactivated or deleted** user (their access is revoked — emailing them task names, comment
   text or contact details leaks workspace data). `authusers` is on the
   `no-unscoped-db-query` ignore list, so lint will not catch a lookup that forgets the tenant.
2. When there is no specific person, or that person is no longer live and someone must still be
   told (a public form alert, a scheduled newsletter whose editor left), use
   `findStaffAlertRecipient(db, tenantId)` from the same file: live users, owner → admin →
   anyone, oldest account first.
3. Gate each half independently with `notificationEnabled()`.
4. **Pass `tenant_id` on every email.** Without it `assertTenantMaySendTransactional` returns
   early, so a suspended or sending-paused workspace still sends, and a bounce cannot be traced
   to a workspace. Only `audience: 'account'` mail (sign-in, billing, deletion) and platform ops
   mail may omit it.
5. Skip notifying when actor == recipient (self-assignment stays silent — tasks, contacts and
   inbox emails all do this).
6. Wrap in try/catch — a notification failure must never fail the business mutation. In a loop
   over several recipients (digests, mentions), catch **per recipient**, so one failure does not
   skip everyone after them.
7. Give the bell entry a `link` (app-relative path) whenever there is a page to open.
8. **One action, one notice.** When one click changes many records, send one notice with the count,
   not one per record (`noticeOfMany` in `modules/emails/controller.ts`).
9. **Write the email in `lib/mail/messages/`**, never at the call site. Its `README.md` has the copy
   rules (news in the subject, who did it first, one button, nothing empty). Compose it from the blocks
   in `lib/mail/email-content.ts`; the frame, dark mode, footer and colours come with
   `TransactionalEmailService`. Mail to supporters also needs `fromOrganization: true`, which puts the
   organization's name on it and sends replies to its contact email.

`checkDueTasks` (daily due/overdue digest, `jobs/handlers/notifications.handlers.ts`) repeats
every day while a task stays overdue, and nothing deletes `notifications` rows. Both are known
and left as product decisions (2026-12-21) — do not "fix" them without asking.

## Urgent notifications: the toast

A notification whose `type` is in `URGENT_NOTIFICATION_TYPES` (`libs/common/src/lib/urgent-notifications.ts`)
is also shown as a toast. **The test: is somebody blocked, or has something stopped, until the reader acts?**
Assigned work, mentions, due tasks and finished exports stay in the bell only. `'warning'` is in the list, so
do not use it for news; `'info'` never toasts.

`apps/frontend/src/app/services/urgent-notifications.service.ts` runs with every navbar poll (60 s, visible
tabs only). It shows each notification once per browser (ids in `localStorage`), ignores those older than 7
days, and shows at most two toasts: one for approvals, with the live number waiting, and one for the rest.
The title is the toast's text, so it must make sense alone; without a `link` the message is used instead.

## Adding a new preference key — ALL of these, or the build/tests break

1. `libs/common/src/lib/schemas/auth.schema.ts` — `NotificationPreferencesObj` (the source type).
2. `apps/backend/src/app/modules/auth/services/auth-service-base.ts` → `sanitizeUser()` defaults object (frontend build fails on the missing property otherwise).
3. `apps/frontend/src/app/experiences/settings/personal-settings-dialog/personal-settings-dialog.ts` — `NOTIF_ROWS` entry + `persistNotifications()` payload. A row names its `emailKey` / `inAppKey` / `smsKey`, needs `defaultOn` (what an absent stored value means), and takes `editorsOnly: true` when it is about something a Viewer never does (the row is hidden from Viewers). This dialog (opened from the avatar menu) is now the ONLY frontend surface for notification preferences — the old `settings.config.ts` / `settings-page.ts` notification section and its group-count spec assertion were removed when preferences moved here (verified 2026-08-22; a comment in `settings.config.ts` documents the move). `loadUserPrefs` iterates `NOTIF_ROWS` generically, so no separate load-side edit exists.
4. Help Center prose if the feature is user-visible (`libs/common/src/lib/help/articles/*`).

## Traps

- `notifications.user_id` = `authusers.id` (FK, ON DELETE CASCADE); `type` is free
  text; `link` is an app-relative path the bell navigates to on click.
- Integration specs that trigger notifications must clean up `notifications` AND
  `user_activity` rows before deleting `authusers` (FK violations otherwise).
- A cron handler that ends with `scheduleNextRun` cannot be called with a test transaction
  (`useTestTransaction`): `scheduleNextRun` opens its own transaction and throws "calling the
  transaction method for a Transaction is not supported". Mock it with `vi.mock('../../lib/jobs/reschedule', …)`
  as `newsletter.handlers.scheduled-notice.spec.ts` does.
- Backend specs need the test database settings in `.env.test`, which the Claude sandbox
  hides. Inside the sandbox the run reports "no tests" and can still look like a pass — run
  `npx vitest run <files>` from `apps/backend` outside the sandbox and check the test count.
- The navbar bell reloads its first page when the panel is opened from outside (focus moving
  between items inside the open panel is ignored, so scrolled-in pages survive) and whenever
  the polled unread count changes in either direction.
- Companion volunteers are NOT users — the pending-approval flow notifies every
  tenant admin/owner (`companion-access/services/access-session.service.ts` → `notifyAdminsOfPendingVolunteer`),
  unconditionally (no preference key, deliberate). It also mints a per-admin
  approve-by-text token and, for the **inviter only**, texts them a one-tap approval
  link when `companion_approval_sms` is on and `profiles.mobile` normalizes.
- Sign-up sheet entries uploaded after their volunteer's access ended also tell every admin/owner,
  by bell only and with no preference key (`modules/stall/services/stall-device.service.ts` →
  `tellAdminsOfHeldEntries`).
- Staff have no phone on `authusers`. `profiles.mobile` is the only staff number — the user
  sets it themselves on the **Profile page** (`mobile` on `UpdateAuthUserObj`), stored
  E.164-normalized because `updateUser` refuses one `normalizeE164` can't reach — and
  the approval SMS above is the **only** staff-facing SMS in the notification system;
  everything else on Twilio goes to companion volunteers (verification codes, assignment
  link delivery via `lib/mail/volunteer-link-notify.ts`) or to ops alerts.
