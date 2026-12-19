#!/bin/bash
# Checks the public pplCRM addresses from a home MacBook and sends the results to the Cloudflare
# uptime Worker (infra/uptime-edge, POST /home-report), which sends the emails. Started every
# 5 minutes by the launchd job that install.sh creates. Runs under the macOS system bash (3.2).
set -u

OPS_HOME="${PPLCRM_OPS_HOME:-$HOME/pplcrm-ops}"
ENV_FILE="${PPLCRM_OPS_ENV:-$HOME/.config/pplcrm-ops/env}"
RETRY_DELAY=10
UPTIME_MAX_AGE_MINUTES=15
KEEP_DAYS=30

# Two settings come from here: UPTIME_STATUS_URL (the Worker's /status address) and
# HOME_REPORT_KEY. Without both, the results are only written to the log.
if [ -f "$ENV_FILE" ]; then . "$ENV_FILE"; fi
UPTIME_URL="${UPTIME_STATUS_URL:-}"
UPTIME_URL="${UPTIME_URL%/status}"

LOG_DIR="$OPS_HOME/site-watch"
LOG="$LOG_DIR/$(date '+%Y-%m-%d').tsv"
mkdir -p "$LOG_DIR"
find "$LOG_DIR" -name '*.tsv' -mtime +$KEEP_DAYS -delete 2>/dev/null

BODY=$(mktemp)
trap 'rm -f "$BODY"' EXIT
REPORT=""

log() { printf '%s\t%s\t%s\t%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" "$2" "$3" | tee -a "$LOG"; }

# record KEY true|false DETAIL — writes the log line and adds the result to the report.
record() {
  local detail
  detail=$(printf '%s' "$3" | LC_ALL=C tr -d '\\"' | LC_ALL=C tr -c '[:print:]' ' ' | head -c 180)
  if [ "$2" = true ]; then log "$1" OK "$detail"; else log "$1" FAIL "$detail"; fi
  REPORT="$REPORT${REPORT:+,}{\"key\":\"$1\",\"ok\":$2,\"detail\":\"$detail\"}"
}

# fetch URL — sets DETAIL; true only for HTTP 200. The body is left in $BODY.
fetch() {
  local out code
  : > "$BODY"
  out=$(curl -sS -L --max-redirs 3 -m 20 -o "$BODY" -w '%{http_code} in %{time_total}s' "$1" 2>&1)
  code=$?
  DETAIL="$1 answered HTTP $out"
  if [ $code -ne 0 ]; then DETAIL="$1 did not answer: $out"; return 1; fi
  case "$out" in 200\ *) return 0 ;; *) return 1 ;; esac
}

# check KEY URL TEXT — healthy means HTTP 200 and TEXT in the page. One retry.
check_once() {
  fetch "$1" || return 1
  grep -qF "$2" "$BODY" && return 0
  DETAIL="$1 answered HTTP 200 without the expected text"
  return 1
}
check() {
  if check_once "$2" "$3" || { sleep $RETRY_DELAY; check_once "$2" "$3"; }; then
    record "$1" true "$DETAIL"
  else
    record "$1" false "$DETAIL"
  fi
}

# The Cloudflare Worker writes lastRunAt every 2 minutes. An old value means it stopped checking.
uptime_once() {
  local last then age
  fetch "$UPTIME_URL/status" || return 1
  last=$(grep -oE '"lastRunAt": *"[^"]+"' "$BODY" | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}')
  then=$(date -j -u -f '%Y-%m-%dT%H:%M:%S' "$last" '+%s' 2>/dev/null)
  if [ -z "$then" ]; then DETAIL="the Cloudflare uptime program gave no time for its last check"; return 1; fi
  age=$(( ($(date '+%s') - then) / 60 ))
  DETAIL="the Cloudflare uptime program last ran $age min ago"
  [ $age -le $UPTIME_MAX_AGE_MINUTES ]
}

# When two unrelated sites are both unreachable, the home internet is down, not pplCRM.
if ! curl -sS -m 10 -o /dev/null https://www.apple.com/library/test/success.html 2>/dev/null \
  && ! curl -sS -m 10 -o /dev/null https://www.google.com/generate_204 2>/dev/null; then
  log internet SKIPPED "this MacBook has no internet; nothing was checked"
  exit 0
fi

check api https://api.pplcrm.com/healthz '"build"'
check worker https://api.pplcrm.com/healthz/worker '"ok"'
check app https://app.pplcrm.com/ 'type="module"'
check volunteer-app https://go.pplcrm.com/ 'type="module"'
check public-forms https://healthcheck.pplforms.com/ 'type="module"'
check website https://www.pplcrm.com/ 'pplCRM'
if [ -z "$UPTIME_URL" ]; then
  log cloudflare-uptime SKIPPED "UPTIME_STATUS_URL is not set in $ENV_FILE"
elif uptime_once || { sleep $RETRY_DELAY; uptime_once; }; then
  record cloudflare-uptime true "$DETAIL"
else
  record cloudflare-uptime false "$DETAIL"
fi

if [ -z "${HOME_REPORT_KEY:-}" ] || [ -z "$UPTIME_URL" ]; then
  log report SKIPPED "HOME_REPORT_KEY or UPTIME_STATUS_URL is not set in $ENV_FILE"
  exit 0
fi
# The key goes through stdin so that it does not show in the process list.
sent=$(printf 'header = "authorization: Bearer %s"\n' "$HOME_REPORT_KEY" \
  | curl -sS -m 20 -K - -H 'content-type: application/json' --data-binary "[$REPORT]" \
      -o /dev/null -w '%{http_code}' "$UPTIME_URL/home-report" 2>&1)
if [ "$sent" = 200 ]; then log report OK "sent"; else log report FAIL "not accepted: $sent"; fi
