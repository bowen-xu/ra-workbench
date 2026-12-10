/** Exact original C07 service cancellation shell host; no process is started by import. */
export const SERVICE_CANCELLATION_HOST=Buffer.from("#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"writing.import-preview\",\"version\":1}}\\n' \"$identity\"\nIFS= read -r ignored\nexit 0\n");
