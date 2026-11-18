/** Exact original session_start/process.rs shell script bytes; not executed in source transfer. */
export const processScripts = [
  "cat > hook-input.json; printf '%s' '{\"continue\":false,\"hookSpecificOutput\":{\"hookEventName\":\"SessionStart\",\"additionalContext\":\"native hook body\"}}'",
  "cat >/dev/null; while [ ! -f second-ready ]; do /bin/sleep 0.01; done; printf 'first context'",
  "cat >/dev/null; touch second-ready; printf '%s' '{\"continue\":false,\"hookSpecificOutput\":{\"hookEventName\":\"SessionStart\",\"additionalContext\":\"second context\"}}'",
  "cat >/dev/null; printf 'failed context'; exit 1"
] as const;
