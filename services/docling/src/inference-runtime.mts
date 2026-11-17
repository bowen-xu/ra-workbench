// The official native runtime enables 1DS telemetry by default. Set its documented
// process-wide opt-out before loading the binding or creating the first OrtEnv.
process.env.ORT_DISABLE_TELEMETRY = "1";
export const runtime = await import("onnxruntime-node");
