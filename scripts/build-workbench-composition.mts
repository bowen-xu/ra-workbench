import fs from "node:fs/promises";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath, pathToFileURL} from "node:url";
import {readWorkbenchBuildPlan} from "./workbench-build-plan.mts";
import {findExcludedWorkbenchPluginSources} from "./workbench-boundaries.mts";
import {logicalProjectPath} from "./project-layout.mts";
import {materializeWorkbenchWeb} from "./materialize-workbench-web.mts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function run(command: string, args: readonly string[], cwd = root, env: NodeJS.ProcessEnv = process.env): void {
  const result = spawnSync(command, args, {cwd, env, stdio: "inherit"});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`workbench_build_failed: ${command} exited with ${result.status}`);
}

export async function buildWorkbenchWeb({checkBoundaries = false, planOnly = false, input = "none"} = {}) {
  const plan = await readWorkbenchBuildPlan(input);
  if (planOnly) return plan;
  // Explicit composition builds also validate the source boundary.
  if (checkBoundaries) run(process.execPath, ["--experimental-transform-types", "scripts/check-workbench-boundaries.mts"]);
  const {withCachedBuild} = await import("./build-artifacts.mts");
  const receipt = await withCachedBuild({
    root, kind: "workbench-web",
    exclude: ["apps/web/public/dictionary"],
    inputs: ["apps/web", "packages/ui", "packages/workbench-capabilities", "scripts", "docs/architecture", "package.json",
      "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"],
  }, async context => {
    const output = context.output;
    await fs.mkdir(output, {recursive: true});
    run(process.execPath, ["--experimental-transform-types", "scripts/prepare-note-query.mts"]);
    run("pnpm", ["exec", "tsc", "-b"], path.join(root, "apps/web"));
    run("pnpm", ["exec", "vite", "build", "--outDir", path.join(output, "web"), "--emptyOutDir"],
      path.join(root, "apps/web"), {...process.env, RESEARCH_ASSISTANT_BUILTIN_PLUGINS: "none"});
    const evidence = JSON.parse(await fs.readFile(path.join(output, "web/workbench-composition.json"), "utf8")) as {plugins: readonly unknown[]; unavailableOptional: readonly string[]};
    const config = path.join(output, "tsconfig.json");
    const runtimeSdkTypeRoots = (plan.runtimeSdkTypeRoots ?? []) as readonly string[];
    const roots = ["apps/web/src/env.d.ts", "apps/web/src/main.selected.tsx", ...runtimeSdkTypeRoots];
    await fs.writeFile(config, JSON.stringify({extends: path.join(root, "tsconfig.base.json"), compilerOptions: {
      jsx: "react-jsx", module: "ESNext", moduleResolution: "Bundler",
      lib: ["ES2022", "ESNext.Disposable", "DOM", "DOM.Iterable"], noEmit: true, resolveJsonModule: true,
      paths: {"@/*": [path.join(root, "apps/web/src/*")]},
    }, files: roots.map(file => path.join(root, file))}, null, 2));
    run("node", [path.join(root, "apps/web/node_modules/typescript/bin/tsc"), "-p", config, "--pretty", "false"]);
    const list = spawnSync("node", [path.join(root, "apps/web/node_modules/typescript/bin/tsc"), "-p", config, "--listFilesOnly"], {cwd: root, encoding: "utf8"});
    if (list.status !== 0) throw new Error(list.stderr || list.stdout);
    const sources = list.stdout.split(/\r?\n/u).filter((file: string) => file.startsWith(root));
    const policy = JSON.parse(await fs.readFile(path.join(root, "docs/architecture/workbench-boundaries.policy.json"), "utf8")) as {contracts: readonly string[]};
    const excluded = findExcludedWorkbenchPluginSources(sources.map((file: string) => logicalProjectPath(root, file)), evidence.plugins as readonly string[], policy.contracts);
    if (excluded.length) throw new Error(`plugin_type_closure_violation：\n${excluded.join("\n")}`);
    await fs.writeFile(path.join(output, "typescript-sources.json"), JSON.stringify(sources, null, 2));
    if (runtimeSdkTypeRoots.length) await fs.writeFile(path.join(output, "typescript-roots.json"), JSON.stringify({roots, runtimeSdkTypeRoots}, null, 2));
    return {status: "passed", plugins: evidence.plugins, unavailableOptional: evidence.unavailableOptional};
  });
  await materializeWorkbenchWeb({root, receipt: receipt as unknown as Parameters<typeof materializeWorkbenchWeb>[0]["receipt"]});
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const planOnly = process.argv.includes("--plan");
  const args = process.argv.slice(2).filter(value => value !== "--plan");
  if (args.length !== 2 || args[0] !== "--plugins" || !args[1]) throw new Error("Usage: pnpm build:workbench [--plan] --plugins none");
  const result = await buildWorkbenchWeb({checkBoundaries: true, planOnly, input: args[1]});
  if (planOnly) console.log(JSON.stringify(result));
  else {
    const receipt = result as unknown as {plugins: readonly string[]; unavailableOptional: readonly string[]; output: string; receipt: unknown; cacheHit: boolean};
    console.log(JSON.stringify({plugins: receipt.plugins, unavailableOptional: receipt.unavailableOptional,
      evidence: receipt.output, output: receipt.output, receipt: receipt.receipt, cacheHit: receipt.cacheHit}));
  }
}
