import {afterEach, describe, expect, it} from "vitest";
import {mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {logicalProjectPath, projectSources} from "./project-layout.mts";
import {workbenchCompositionPlugin} from "../apps/web/workbenchCompositionPlugin.ts";
import {checkWorkbenchBoundaries, collectWorkbenchImports, type BoundaryBaseline, type BoundaryPolicy} from "./workbench-boundaries.mts";

const roots: string[] = [];
function fixture(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-layout-")));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    const target = join(root, file);
    mkdirSync(dirname(target), {recursive: true});
    writeFileSync(target, text);
  }
  return root;
}
function link(root: string, target: string, alias: string): void {
  mkdirSync(dirname(join(root, alias)), {recursive: true});
  symlinkSync(join(root, target), join(root, alias));
}
afterEach(() => {for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true});});
const core = "apps/web/src/core/";
const policy: BoundaryPolicy = {schemaVersion: 1, publicEntries: [core + "public/ui.ts"], contracts: []};
const baseline: BoundaryBaseline = {schemaVersion: 1, workItems: {migration: "Retain exact original edges"}, exceptions: []};
const support = {
  [core + "private.ts"]: "export const value = 1;",
  [core + "public/ui.ts"]: 'export {value} from "../private";',
};
const manifest = (id: string): string => `export const declaration = {id: ${JSON.stringify(id)}, apiVersion: 1} as const;`;

describe("root-local project source discovery", () => {
  it("checks an independent Workbench with no plugins and never infers a sibling checkout", () => {
    const parent = fixture({
      "checkout/apps/web/src/core/private.ts": "export const value = 1;",
      "checkout/apps/web/src/core/feature.ts": 'import {value} from "./private";',
      "plugins/ra-unrelated/src/public/manifest.ts": 'throw new Error("must not read the surrounding workspace");',
    });
    const root = join(parent, "checkout");
    expect(projectSources(root).filter(([, logical]) => logical.startsWith("plugins/"))).toEqual([]);
    const edges = collectWorkbenchImports(root);
    expect(edges).toEqual([expect.objectContaining({from: core + "feature.ts", target: core + "private.ts"})]);
    expect(checkWorkbenchBoundaries(edges, policy, baseline).ok).toBe(true);
  });

  it("preserves workspace and original plugin logical paths using manifest identities", () => {
    const identities = [
      ["ra-literature-library", "literature_library"], ["ra-note-manager", "note_manager"],
      ["ra-writing-projects", "writing_projects"], ["renamed-checkout", "future-tools"],
    ] as const;
    const root = fixture(Object.fromEntries(identities.map(([directory, id]) => [
      `plugins/${directory}/src/public/manifest.ts`, manifest(id),
    ])));
    const sources = projectSources(root);
    for (const [directory, id] of identities) {
      expect(logicalProjectPath(root, join(root, `plugins/${directory}/src/private.ts`), sources)).toBe(`plugins/${id}/src/private.ts`);
      expect(logicalProjectPath(root, join(root, `plugins/${directory}-other/src/private.ts`), sources)).toBe(`plugins/${directory}-other/src/private.ts`);
    }
    for (const [physical, logical] of [
      ["ra-workbench/apps/web/src/core/private.ts", core + "private.ts"],
      ["ra-workbench/packages/example/src/index.ts", "packages/example/src/index.ts"],
      ["ra-workbench-sdk/packages/example/src/index.ts", "packages/example/src/index.ts"],
    ] as const) expect(logicalProjectPath(root, join(root, physical), sources)).toBe(logical);
  });

  it("parses only the exported top-level manifest ID without evaluating its module", () => {
    const root = fixture({
      "plugins/renamed/src/public/manifest.ts": `
        throw new Error("manifest must never execute");
        const unrelated = {id: "not_the_owner"};
        export const declaration = ({provides: [{id: "also_not_the_owner"}], "id": "actual_owner", apiVersion: 1}
          as const) satisfies Record<string, unknown>;
      `,
    });
    expect(logicalProjectPath(root, join(root, "plugins/renamed/src/private.ts"))).toBe("plugins/actual_owner/src/private.ts");
  });

  it.each([
    'export const manifest = {id: "../escape"};',
    'export const manifest = {id: "core"};',
    'export const manifest = {id: getIdentity()};',
    'export const manifest = {...other, id: "ambiguous"};',
    'export const a = {id: "first"}; export const b = {id: "second"};',
  ])("fails closed rather than ignoring an invalid manifest: %s", text => {
    const root = fixture({"plugins/renamed/src/public/manifest.ts": text});
    expect(() => projectSources(root)).toThrow("plugin_source_manifest_invalid");
  });

  it("rejects two physical plugin owners claiming the same logical ID", () => {
    const root = fixture({
      "plugins/first/src/public/manifest.ts": manifest("same_owner"),
      "plugins/second/src/public/manifest.ts": manifest("same_owner"),
    });
    expect(() => collectWorkbenchImports(root)).toThrow("plugin_source_identity_conflict");
  });
});

describe("discovered plugin boundary enforcement", () => {
  it("scans physical integration sources and normalizes both sides of generic dev URLs", () => {
    const root = fixture({
      "ra-workbench/apps/web/src/core/private.ts": "export const value = 1;",
      "ra-workbench/apps/web/src/core/feature.ts": 'void import("/plugins/custom_owner/src/private.ts?raw");',
      "plugins/arbitrary-checkout/src/public/manifest.ts": manifest("custom_owner"),
      "plugins/arbitrary-checkout/src/private.ts": 'import {value} from "/src/core/private.ts";',
    });
    const edges = collectWorkbenchImports(root);
    expect(edges).toContainEqual(expect.objectContaining({from: core + "feature.ts", target: "plugins/custom_owner/src/private.ts"}));
    const report = checkWorkbenchBoundaries(edges, policy, baseline);
    expect(report.violations).toEqual(expect.arrayContaining([
      expect.objectContaining({from: core + "feature.ts", reason: "core-plugin-implementation"}),
      expect.objectContaining({from: "plugins/custom_owner/src/private.ts", target: core + "private.ts", reason: "plugin-private-import"}),
    ]));
  });

  it("discovers arbitrary plugin-root links and counts a shared physical source only once", () => {
    const root = fixture({...support,
      "checkouts/renamed/src/public/manifest.ts": manifest("linked_owner"),
      "checkouts/renamed/src/feature.test.ts": 'import {value} from "/src/core/private.ts";',
      "checkouts/renamed/src/lib/feature.ts": 'import type {value} from "/src/core/private.ts";',
      "checkouts/renamed/lib/output.ts": 'throw new Error("build output is not source");',
    });
    link(root, "checkouts/renamed", "plugins/alias_one");
    link(root, "checkouts/renamed", "plugins/alias_two");
    const edges = collectWorkbenchImports(root);
    expect(edges.map(edge => edge.from)).toEqual([
      core + "public/ui.ts", "plugins/linked_owner/src/feature.test.ts", "plugins/linked_owner/src/lib/feature.ts",
    ]);
    expect(checkWorkbenchBoundaries(edges, policy, baseline).violations).toEqual([
      expect.objectContaining({reason: "plugin-private-import", typeOnly: false}),
      expect.objectContaining({reason: "plugin-private-import", typeOnly: true}),
    ]);
  });

  it("keeps manifest-less source directories inside the checks rather than ignoring them", () => {
    const root = fixture({...support, "plugins/new_owner/src/private.ts": 'import {value} from "/src/core/private.ts";'});
    expect(checkWorkbenchBoundaries(collectWorkbenchImports(root), policy, baseline).violations).toEqual([
      expect.objectContaining({from: "plugins/new_owner/src/private.ts", reason: "plugin-private-import"}),
    ]);
  });

  it("uses the same owner for contracts, private reexports, CSS, resources and cross-plugin imports", () => {
    const contract = "plugins/linked_owner/src/public/contracts.ts";
    const root = fixture({...support,
      "checkouts/custom/src/public/manifest.ts": manifest("linked_owner"),
      "checkouts/custom/src/public/contracts.ts": "export const runtime = true;",
      "checkouts/custom/src/private.css": '@import "/src/core/private.css";',
      "checkouts/custom/src/private.ts": 'import {other} from "/plugins/other_owner/src/private.ts"; new URL("/src/core/private.ts", import.meta.url);',
      "plugins/other_checkout/src/public/manifest.ts": manifest("other_owner"),
      "plugins/other_checkout/src/private.ts": "export const other = 1;",
      [core + "private.css"]: "a {}",
    });
    link(root, "checkouts/custom", "plugins/unlisted_alias");
    const report = checkWorkbenchBoundaries(collectWorkbenchImports(root), {...policy, contracts: [contract]}, baseline);
    expect(report.violations).toEqual(expect.arrayContaining([
      expect.objectContaining({from: contract, reason: "contract-runtime-code"}),
      expect.objectContaining({kind: "css-import", reason: "plugin-private-import"}),
      expect.objectContaining({kind: "resource-url", reason: "plugin-private-import"}),
      expect.objectContaining({target: "plugins/other_owner/src/private.ts", reason: "plugin-private-import"}),
    ]));
  });

  it("retains the exact Core computed-import port and budget after source discovery", () => {
    const source = core + "runtime/plugins/loader.ts";
    const text = 'async function importRuntimeModule(entryUrl: string) { return import(entryUrl); }';
    const root = fixture({...support, [source]: text,
      "checkouts/custom/src/public/manifest.ts": manifest("linked_owner"),
      "checkouts/custom/src/loader.ts": text,
    });
    link(root, "checkouts/custom", "plugins/alias");
    const scoped = {...policy, runtimeImportPorts: [{source, kind: "dynamic-import", expression: "entryUrl",
      function: "importRuntimeModule", count: 1, description: "The existing exact Core loader port"}]};
    const edges = collectWorkbenchImports(root);
    expect(checkWorkbenchBoundaries(edges, scoped, baseline).violations).toEqual([
      expect.objectContaining({from: "plugins/linked_owner/src/loader.ts", reason: "computed-import"}),
    ]);
    writeFileSync(join(root, source), text.replace("return import(entryUrl)", "await import(entryUrl); return import(entryUrl)"));
    expect(checkWorkbenchBoundaries(collectWorkbenchImports(root), scoped, baseline).violations).toHaveLength(2);
  });

  it("prunes secret/dependency/cache trees and links to them before reading manifests or sources", () => {
    const excluded = ["confidential", "node_modules", ".dependencies", ".git", ".generated", ".archive", ".tmp", ".cache", ".pnpm-store", "target"];
    const files: Record<string, string> = {...support, "plugins/safe/src/feature.ts": 'import {value} from "/src/core/public/ui.ts";'};
    for (const name of excluded) {
      files[`plugins/${name}/src/public/manifest.ts`] = "invalid manifest must not be read";
      files[`plugins/safe/src/${name}/trap.ts`] = "void import(computed);";
      files[`${name}/src/public/manifest.ts`] = "invalid manifest must not be read";
      files[`${name}/trap.ts`] = "void import(computed);";
    }
    const root = fixture(files);
    for (const [index, name] of excluded.entries()) {
      link(root, name, `plugins/alias_${index}`);
      link(root, `${name}/trap.ts`, `plugins/safe/src/alias_${index}.ts`);
    }
    const edges = collectWorkbenchImports(root);
    expect(edges.map(edge => edge.from)).toEqual([core + "public/ui.ts", "plugins/safe/src/feature.ts"]);
    expect(checkWorkbenchBoundaries(edges, policy, baseline).ok).toBe(true);
    expect(collectWorkbenchImports(root, excluded)).toEqual([]);
  });

  it("rejects an aliased manifest inside a prohibited tree without reading its contents", () => {
    const root = fixture({...support, "confidential/manifest.ts": "must not parse this content", "plugins/safe/src/feature.ts": "export {};"});
    link(root, "confidential", "plugins/safe/src/public");
    expect(() => collectWorkbenchImports(root)).toThrow("plugin_source_manifest_outside_sources");
  });
});

describe("production composition source closure", () => {
  function generate(modules: readonly string[]): unknown[] {
    const plugin = workbenchCompositionPlugin("none"), assets: unknown[] = [];
    if (typeof plugin.configResolved !== "function" || typeof plugin.generateBundle !== "function")
      throw new Error("Expected production composition hooks");
    Reflect.apply(plugin.configResolved, undefined, [{command: "build"}]);
    Reflect.apply(plugin.generateBundle, {
      getModuleIds: () => modules.values(),
      error(message: string): never {throw new Error(message);},
      emitFile(asset: unknown) {assets.push(asset);},
    }, [{}, {}, false]);
    return assets;
  }

  it.each(["note_manager", "ra-note-manager", "literature_library", "writing_projects", "future-tools"])("rejects any plugin source owner, including %s", id => {
    expect(() => generate([`/synthetic/workspace/plugins/${id}/src/private.ts`])).toThrow("plugin_build_closure_violation");
  });

  it("retains the plugin-free Core receipt without forbidding neutral note resources", () => {
    const modules = ["/synthetic/workspace/apps/web/src/core/public/noteResources.ts"];
    expect(generate(modules)).toEqual([{
      type: "asset", fileName: "workbench-composition.json",
      source: JSON.stringify({plugins: [], unavailableOptional: [], modules}, null, 2),
    }]);
  });
});
