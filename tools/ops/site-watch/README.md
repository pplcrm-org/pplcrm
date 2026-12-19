# Checks from a MacBook at home

A MacBook that is always on checks the public pplCRM addresses every 5 minutes and sends the
results to the Cloudflare uptime Worker ([`infra/uptime-edge`](../../../infra/uptime-edge/README.md)),
which sends the emails.

It adds two things the Worker does not do: it checks the web pages as well as the API, and it
notices when the Worker itself stops checking. The Worker still sends the outage texts. This
MacBook does not replace it, because a home has power cuts and internet outages.

| Checked                                                      | Healthy means                             |
| ------------------------------------------------------------ | ----------------------------------------- |
| API, background worker                                       | HTTP 200 and the expected text            |
| CRM app, volunteer app, public forms host, marketing website | HTTP 200 and the expected text            |
| Cloudflare uptime Worker                                     | its last check was at most 15 minutes ago |

- Two failing reports in a row (5 to 10 minutes) send one email. Working again sends one email.
- When the API or background worker is already failing the Worker's own check, no second email is sent.
- When the home internet is down, nothing is checked and nothing counts as failing.
- When no report arrives for 3 hours, the Worker sends one email.
- If all of Cloudflare is down, no email can be sent, because the Worker sends them.

## Install

Copy this folder to the MacBook, for example to `~/pplcrm-ops/tools/site-watch`, and run
`install.sh` there. `install.sh --remove` removes the job. To update, copy the folder again.

Settings, in `~/.config/pplcrm-ops/env` on the MacBook (never in the repository):

```bash
UPTIME_STATUS_URL=https://pplcrm-uptime.<account>.workers.dev/status
HOME_REPORT_KEY=...   # the same value as the GitHub secret HOME_REPORT_KEY
```

The job runs inside the signed-in user's session. After a restart it starts when that user signs in.
Results are in `~/pplcrm-ops/site-watch/<date>.tsv` for 30 days.

## What is stored on the MacBook

Only the two settings above and the results. `HOME_REPORT_KEY` can do one thing: send check results.
Do not put Postmark, Azure, GitHub or Stripe keys on a MacBook whose disk is not encrypted.
