// Original src/bin/ai_calibration.rs, Workbench c54f796. Synthetic, explicitly confirmed runs only.
import {DEVELOPMENT_DATA} from '../../../../services/core/src/app/development-build.mts';
import type {CalibrationPricing, CalibrationRunOptions} from '../../../../services/core/src/ai/calibration-runner.mts';

const ALLOWED = new Set([
  '--scenarios', '--output', '--credentials', '--case', '--model', '--base-url',
  '--timeout-ms', '--max-output-tokens', '--input-cost-microusd-per-million',
  '--cache-hit-cost-microusd-per-million', '--cache-miss-cost-microusd-per-million',
  '--output-cost-microusd-per-million', '--cost-basis', '--confirmation',
]);
const PRICING_KEYS = [
  '--input-cost-microusd-per-million', '--cache-hit-cost-microusd-per-million',
  '--cache-miss-cost-microusd-per-million', '--output-cost-microusd-per-million', '--cost-basis',
] as const;
const U64_MAX = 18446744073709551615n;
const U32_MAX = 4294967295n;

export function parseOptions(arguments_: readonly string[]): CalibrationRunOptions {
  const values = parsePairs(arguments_);
  const pricing = parsePricing(values);
  return {
    scenariosPath: requiredPath(values, '--scenarios'),
    outputPath: requiredPath(values, '--output'),
    credentialsPath: requiredPath(values, '--credentials'),
    caseId: values.get('--case') ?? null,
    baseUrl: values.get('--base-url') ?? 'https://api.deepseek.com',
    modelId: required(values, '--model'),
    timeoutMs: optionalNumber(values, '--timeout-ms', 60000n, U64_MAX),
    maxOutputTokens: Number(optionalNumber(values, '--max-output-tokens', 2000n, U32_MAX)),
    pricing,
  };
}

export function parsePairs(arguments_: readonly string[]): Map<string, string> {
  if (arguments_.length % 2 !== 0) throw usage();
  const values = new Map<string, string>();
  for (let index = 0; index < arguments_.length; index += 2) {
    const key = arguments_[index]!;
    if (!ALLOWED.has(key) || values.has(key)) throw usage();
    values.set(key, arguments_[index + 1]!);
  }
  if (values.get('--confirmation') !== 'synthetic-data-may-incur-cost') {
    throw '必须显式提供 --confirmation synthetic-data-may-incur-cost';
  }
  return values;
}

export function parsePricing(values: ReadonlyMap<string, string>): CalibrationPricing | null {
  const present = PRICING_KEYS.filter(key => values.has(key)).length;
  if (present === 0) return null;
  if (present !== PRICING_KEYS.length) throw '价格参数必须五项同时提供；未知成本请全部省略';
  return {
    inputMicrousdPerMillion: requiredNumber(values, '--input-cost-microusd-per-million'),
    cacheHitMicrousdPerMillion: requiredNumber(values, '--cache-hit-cost-microusd-per-million'),
    cacheMissMicrousdPerMillion: requiredNumber(values, '--cache-miss-cost-microusd-per-million'),
    outputMicrousdPerMillion: requiredNumber(values, '--output-cost-microusd-per-million'),
    costBasis: required(values, '--cost-basis'),
  };
}

function requiredPath(values: ReadonlyMap<string, string>, key: string): string {
  // PathBuf::from preserves the supplied path; do not resolve, trim or open it here.
  return required(values, key);
}

function required(values: ReadonlyMap<string, string>, key: string): string {
  const value = values.get(key);
  if (value === undefined || value.trim() === '') throw usage();
  return value;
}

function number(value: string, key: string, maximum: bigint): bigint {
  // Rust unsigned FromStr accepts an optional leading +, ASCII decimal digits and no whitespace.
  if (!/^\+?[0-9]+$/.test(value)) throw `${key} 必须是非负整数`;
  const parsed = BigInt(value);
  if (parsed > maximum) throw `${key} 必须是非负整数`;
  return parsed;
}

function requiredNumber(values: ReadonlyMap<string, string>, key: string): bigint {
  return number(required(values, key), key, U64_MAX);
}

function optionalNumber(values: ReadonlyMap<string, string>, key: string, fallback: bigint, maximum: bigint): bigint {
  const value = values.get(key);
  return value === undefined ? fallback : number(value, key, maximum);
}

function usage(): string {
  return '用法：pnpm ai:calibration:run -- --scenarios <json> --output <new-json> --credentials <exact-json-path> --model <model-id> --confirmation synthetic-data-may-incur-cost [--case <exact-case-id>] [--base-url <official-url>] [--timeout-ms <ms>] [--max-output-tokens <n>]；价格五项参数必须同时提供';
}

async function main(): Promise<void> {
  try {
    // The original lib export is feature=development-data; it does not additionally require debug_assertions.
    if (!DEVELOPMENT_DATA) throw 'AI calibration entry is absent from the production build';
    const options = parseOptions(process.argv.slice(2));
    const {runCalibration} = await import('../../../../services/core/src/ai/calibration-runner.mts');
    const caseCount = await runCalibration(options);
    process.stdout.write(`Wrote calibration run artifact for ${caseCount} synthetic cases\n`);
  } catch (cause) {
    process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`);
    process.exit(1);
  }
}

await main();
