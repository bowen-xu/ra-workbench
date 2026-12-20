import type { RunLimits } from '@research-assistant/agent-core/runner';

export const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
export const GEMINI_DEFAULT_MAX_OUTPUT_TOKENS = 65536;

const MAX_OUTPUT_TOKENS_U32 = 0xffff_ffff;
const MAX_SCALED_RESPONSE_BYTES = 2n * 1024n * 1024n;

/**
 * Resolves the effective max_output_tokens for a prepared model:
 * prefers the model catalog's real outputTokenLimit when available,
 * falls back to the provider default, and clamps safely against the
 * model's context window (at most half the window, at least 1 token).
 */
export function resolveMaxOutputTokens(
  defaultMaxOutputTokens: number,
  outputTokenLimit: bigint | null,
  contextWindowTokens: bigint | null,
): number {
  const fallback = Number.isInteger(defaultMaxOutputTokens) && defaultMaxOutputTokens > 0
    ? Math.min(defaultMaxOutputTokens, MAX_OUTPUT_TOKENS_U32)
    : DEFAULT_MAX_OUTPUT_TOKENS;
  let desired = BigInt(fallback);
  if (outputTokenLimit !== null && outputTokenLimit > 0n) {
    desired = outputTokenLimit > BigInt(MAX_OUTPUT_TOKENS_U32)
      ? BigInt(MAX_OUTPUT_TOKENS_U32)
      : outputTokenLimit;
  }
  if (contextWindowTokens !== null && contextWindowTokens > 0n) {
    const windowHalf = contextWindowTokens / 2n;
    const safeCeiling = windowHalf > 0n ? windowHalf : 1n;
    if (desired > safeCeiling) {
      desired = safeCeiling;
    }
  }
  return Math.max(1, Number(desired));
}

/**
 * Scales response text and tool-argument byte ceilings alongside
 * max_output_tokens so multi-byte UTF-8 outputs and large tool calls
 * are not rejected before reaching the token limit.
 */
export function scaledResponseLimits(
  current: RunLimits['response'],
  maxOutputTokens: number,
): RunLimits['response'] {
  const desired = BigInt(Math.max(1, maxOutputTokens)) * 8n;
  const bounded = desired > MAX_SCALED_RESPONSE_BYTES ? MAX_SCALED_RESPONSE_BYTES : desired;
  return {
    ...current,
    textBytes: bounded > current.textBytes ? bounded : current.textBytes,
    argumentBytes: bounded > current.argumentBytes ? bounded : current.argumentBytes,
  };
}
