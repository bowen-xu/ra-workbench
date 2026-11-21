import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { collectWorkbenchImports, checkWorkbenchBoundaries, type BoundaryPolicy, type BoundaryBaseline } from "./workbench-boundaries.mts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string): unknown => JSON.parse(readFileSync(resolve(root, path), "utf8"));
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function strings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}
function assertPolicy(value: unknown): asserts value is BoundaryPolicy {
  if (!record(value) || typeof value.schemaVersion !== "number") throw new Error("Unsupported boundary policy schema");
  for (const field of ["publicEntries", "contracts"] as const) {
    if (!strings(value[field])) throw new Error("Invalid boundary policy " + field);
  }
  for (const field of ["browserTestEntries", "browserTestHelpers", "testAssemblyEntries"] as const) {
    if (value[field] !== undefined && !strings(value[field])) throw new Error("Invalid boundary policy " + field);
  }
  if (value.runtimeImportPorts !== undefined && (!Array.isArray(value.runtimeImportPorts)
    || !value.runtimeImportPorts.every(port => record(port)
      && ["source", "kind", "expression", "function", "description"].every(field => typeof port[field] === "string")
      && typeof port.count === "number"))) throw new Error("Runtime import ports must be an array of exact Core sites");
}
function assertBaseline(value: unknown): asserts value is BoundaryBaseline {
  if (!record(value) || typeof value.schemaVersion !== "number" || !record(value.workItems)
    || !Object.values(value.workItems).every(item => typeof item === "string")
    || !Array.isArray(value.exceptions) || !value.exceptions.every(entry => Array.isArray(entry)
      && entry.length >= 6 && entry.slice(0, 4).every((item: unknown) => typeof item === "string")
      && typeof entry[4] === "number" && typeof entry[5] === "string")) throw new Error("Invalid boundary exception");
}
const policy = read("docs/architecture/workbench-boundaries.policy.json");
assertPolicy(policy);
const baseline = read("docs/architecture/workbench-boundaries.baseline.json");
assertBaseline(baseline);
for (const file of [...policy.publicEntries, ...policy.contracts, ...(policy.browserTestEntries ?? []), ...(policy.testAssemblyEntries ?? [])])
  if (!existsSync(resolve(root, file))) throw new Error(`Missing public boundary file: ${file}`);
const report = checkWorkbenchBoundaries(collectWorkbenchImports(root),
  policy, baseline);
if (process.argv.includes("--json")) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
else {
  for (const edge of report.violations)
    process.stderr.write(`${edge.from}:${edge.line} ${edge.reason}: ${edge.target} [${edge.names}]\n`);
  for (const item of report.stale)
    process.stderr.write(`Remove resolved migration exception: ${item.key}\n`);
  process.stdout.write(`Workbench boundaries: ${report.ok ? "pass" : "FAIL"}; ${report.checkedImports} imports; ${report.legacyReferences} exact legacy references.\n`);
}
if (!report.ok) process.exitCode = 1;
