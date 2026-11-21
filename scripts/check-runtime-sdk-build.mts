import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {InspectionProgram} from "./typescript-program.mts";
import * as ts from "typescript/unstable/ast";
import {fileURLToPath} from "node:url";

interface RuntimeGraph {
  readonly modules: readonly string[];
  readonly facadeBuild: string;
  readonly owners: readonly {readonly module: string; readonly chunks: readonly unknown[]}[];
  readonly facades: readonly {readonly fileName: string; readonly exports: readonly string[]}[];
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function strings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}
function assertGraph(value: unknown): asserts value is RuntimeGraph {
  assert.ok(record(value) && strings(value.modules) && typeof value.facadeBuild === "string"
    && Array.isArray(value.owners) && value.owners.every(owner => record(owner) && typeof owner.module === "string" && Array.isArray(owner.chunks))
    && Array.isArray(value.facades) && value.facades.every(facade => record(facade) && typeof facade.fileName === "string" && strings(facade.exports)), "Invalid runtime SDK build graph");
}
export async function checkRuntimeSdkBuild(core: string, plugin: string) {
  const graph: unknown = JSON.parse(await fs.readFile(path.join(core, "runtime-sdk.json"), "utf8"));
  assertGraph(graph);
  const composition: unknown = JSON.parse(await fs.readFile(path.join(core, "workbench-composition.json"), "utf8"));
  assert.ok(record(composition), "Invalid workbench composition");
  assert.deepEqual(composition.plugins, []);
  assert.ok(!graph.modules.some(module => /(?:^|\/)src\/plugins\/|(?:^|\/)plugins\/[^/]+\/src\//u.test(module.replaceAll("\\", "/"))),
    "Core's actual module graph must exclude application and root plugin implementations");
  assert.equal(graph.facadeBuild, "same-core-multi-entry");
  assert.ok(graph.owners.some(owner => owner.module.includes("NotesClient")), "Core's real note resource owner must be present");
  assert.ok(graph.owners.some(owner => owner.module.includes("node_modules/react/")), "Core's real React module must be present");
  assert.ok(graph.owners.every(owner => owner.chunks.length === 1));
  const required: {url: string; names: string[]}[] = [];
  const files = (await fs.readdir(plugin)).filter(file => file.endsWith(".js"));
  const inspection = new InspectionProgram(path.resolve(plugin), files.map(file => path.resolve(plugin, file)));
  try {
    for (const file of files) {
      const source = inspection.sourceFile(path.resolve(plugin, file));
      for (const node of source.statements) {
        if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
        const url = node.moduleSpecifier.text;
        if (!url.startsWith("/sdk/v1/")) continue;
        const facade = graph.facades.find(value => "/" + value.fileName === url);
        assert.ok(facade, `Core does not provide ${url}`);
        await fs.access(path.join(core, facade.fileName));
        const names = [];
        if (node.importClause?.name) names.push("default");
        if (node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
          names.push(...node.importClause.namedBindings.elements.map(value => (value.propertyName ?? value.name).text));
        }
        for (const name of names) assert.ok(facade.exports.includes(name), `${url} is missing actual plugin import ${name}`);
        required.push({url, names});
      }
    }
  } finally {inspection.close();}
  assert.ok(required.length > 0, "Read the actual constructed plugin entry, not an empty fixture");
  const result = {status: "passed", core: path.resolve(core), plugin: path.resolve(plugin),
    modules: graph.modules.length, facadeCount: graph.facades.length, importedModules: required.length,
    actualNamedImports: required.reduce((sum, value) => sum + value.names.length, 0), owners: graph.owners, required};
  await fs.writeFile(path.join(core, "runtime-sdk-consumer-check.json"), JSON.stringify(result, null, 2) + "\n");
  return result;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [core, plugin] = process.argv.slice(2);
  if (!core || !plugin || process.argv.length !== 4) throw new Error("Usage: node scripts/check-runtime-sdk-build.mts <core-output> <plugin-package>");
  const result = await checkRuntimeSdkBuild(core, plugin);
  console.log(JSON.stringify({status: result.status, facadeCount: result.facadeCount, importedModules: result.importedModules,
    actualNamedImports: result.actualNamedImports, receipt: path.resolve(core, "runtime-sdk-consumer-check.json")}));
}
