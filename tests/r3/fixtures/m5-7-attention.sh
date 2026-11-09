#!/usr/bin/env bash
# Report Claude "waiting for you" moments to the Paseo terminal tab (official /api/terminal-activity, same as Paseo's own hooks).
# Usage (from Claude Code hooks): attention.sh ask   -> needs-input (question menu or permission dialog shown)
#                                 attention.sh resume -> running, only if this script set needs-input before
# No-op outside Paseo terminals. Never fails the hook. Token goes through stdin, not argv.
[ -n "$PASEO_TERMINAL_ID" ] && [ -n "$PASEO_ACTIVITY_TOKEN" ] && [ -n "$PASEO_TERMINAL_ACTIVITY_URL" ] || exit 0
cat > /dev/null 2>&1   # drain hook input
marker="${TEMP:-/tmp}/paseo-attention-${PASEO_TERMINAL_ID}"
case "$1" in
  ask) state="needs-input"; : > "$marker" ;;
  resume) [ -f "$marker" ] || exit 0; rm -f "$marker"; state="running" ;;
  *) exit 0 ;;
esac
printf '{"terminalId":"%s","token":"%s","state":"%s"}' "$PASEO_TERMINAL_ID" "$PASEO_ACTIVITY_TOKEN" "$state" |
  curl -s -m 2 -o /dev/null -X POST -H 'content-type: application/json' --data-binary @- "$PASEO_TERMINAL_ACTIVITY_URL" 2>/dev/null
exit 0
