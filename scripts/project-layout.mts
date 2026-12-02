import {existsSync, readdirSync, realpathSync, statSync} from "node:fs";
import path from "node:path";
import * as ts from "typescript/unstable/ast";
import {InspectionProgram} from "./typescript-program.mts";

type ProjectSource = readonly [physical: string, logical: string];
const workspaceSources: readonly ProjectSource[] = [
  ["ra-workbench/apps", "apps"],
  ["ra-workbench/packages", "packages"],
  ["ra-workbench-sdk/packages", "packages"],
];

/** Check both the requested and canonical path before entering a source tree.
 * A plugin-root link is discoverable, but cannot disguise a dependency or secret tree. */
export function isProjectSourcePath(root: string, file: string): boolean {
  const excluded = new Set(["confidential", "node_modules", ".dependencies", ".generated", ".git", ".archive", ".tmp", ".cache", ".pnpm-store", "target"]);
  const allowed = (value: string): boolean => !path.relative(root, value).split(path.sep).some(part => excluded.has(part));
  return allowed(file) && (!existsSync(file) || allowed(realpathSync(file)));
}

function manifestId(source: ts.SourceFile): string {
  const ids: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const declaration of statement.declarationList.declarations) {
      let value = declaration.initializer;
      while (value && (ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value))) value = value.expression;
      if (!value || !ts.isObjectLiteralExpression(value)) continue;
      const properties = value.properties.filter(property => "name" in property && property.name &&
        (ts.isIdentifier(property.name) || ts.isStringLiteralLikeNode(property.name)) && property.name.text === "id");
      if (properties.length === 0) continue;
      const property = properties[0];
      if (properties.length !== 1 || value.properties.some(ts.isSpreadAssignment) || !property || !ts.isPropertyAssignment(property)
        || !ts.isStringLiteralLikeNode(property.initializer)) throw new Error("plugin_source_manifest_invalid: " + source.fileName);
      ids.push(property.initializer.text);
    }
  }
  const id = ids[0];
  if (ids.length !== 1 || id === undefined || !/^[a-z][a-z0-9_-]*$/u.test(id) || id === "core")
    throw new Error("plugin_source_manifest_invalid: " + source.fileName);
  return id;
}

/** Normalize only this root's immediate plugin checkouts/links. The source
 * manifest supplies identity, not permissions; it is parsed, never evaluated. */
export function projectSources(root: string): readonly ProjectSource[] {
  const plugins = path.resolve(root, "plugins");
  if (!isProjectSourcePath(root, plugins) || !existsSync(plugins)) return workspaceSources;
  const candidates = readdirSync(plugins, {withFileTypes: true}).flatMap(entry => {
    const directory = path.resolve(plugins, entry.name);
    if (!isProjectSourcePath(root, directory) || !existsSync(directory) || !statSync(directory).isDirectory()) return [];
    const manifest = path.resolve(directory, "src/public/manifest.ts");
    if (!isProjectSourcePath(root, manifest)) throw new Error("plugin_source_manifest_outside_sources: " + directory);
    return [{directory, manifest: existsSync(manifest) ? manifest : undefined, name: entry.name}];
  }).sort((a, b) => a.directory.localeCompare(b.directory));
  const manifests = candidates.flatMap(candidate => candidate.manifest ? [candidate.manifest] : []);
  const inspection = manifests.length ? new InspectionProgram(root, manifests) : undefined;
  const sources: ProjectSource[] = [...workspaceSources];
  const owners = new Map<string, string>();
  const physicalOwners = new Map<string, string>();
  try {
    for (const candidate of candidates) {
      const id = candidate.manifest && inspection ? manifestId(inspection.sourceFile(candidate.manifest)) : candidate.name;
      const canonical = realpathSync(candidate.directory), logical = "plugins/" + id;
      if ((owners.has(id) && owners.get(id) !== canonical) || (physicalOwners.has(canonical) && physicalOwners.get(canonical) !== id))
        throw new Error("plugin_source_identity_conflict: " + candidate.directory);
      owners.set(id, canonical);
      physicalOwners.set(canonical, id);
      for (const directory of new Set([candidate.directory, canonical])) {
        const physical = path.relative(root, directory).split(path.sep).join("/");
        if (!sources.some(([existing]) => existing === physical)) sources.push([physical, logical]);
      }
    }
    return sources;
  } finally {inspection?.close();}
}

export function logicalProjectPath(root: string, file: string, sources = projectSources(root)): string {
  const relative = path.relative(root, file).split(path.sep).join("/");
  const mapping = sources.find(([physical]) => relative === physical || relative.startsWith(physical + "/"));
  return mapping ? mapping[1] + relative.slice(mapping[0].length) : relative;
}
