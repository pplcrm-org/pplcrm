#!/bin/bash
# Installs (or with --remove, removes) the launchd job that runs watch.sh every 5 minutes.
# Run it on the MacBook that does the checking, from the folder that will stay there.
set -eu

DIR=$(cd "$(dirname "$0")" && pwd)
LABEL=com.pplcrm.ops-site-watch
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
OPS_HOME="${PPLCRM_OPS_HOME:-$HOME/pplcrm-ops}"
DOMAIN="gui/$(id -u)"

if [ "${1:-}" = "--remove" ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "removed $LABEL (logs under $OPS_HOME/site-watch were left in place)"
  exit 0
fi

mkdir -p "$OPS_HOME/site-watch" "$HOME/Library/LaunchAgents"
chmod +x "$DIR/watch.sh"
sed -e "s|__DIR__|$DIR|g" -e "s|__OPS_HOME__|$OPS_HOME|g" "$DIR/$LABEL.plist.template" > "$PLIST"
plutil -lint -s "$PLIST"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "installed $LABEL — runs every 5 minutes; log: $OPS_HOME/site-watch/<date>.tsv"
