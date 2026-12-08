// @vitest-environment happy-dom
/** Explicit artifact qualification only. The finite runner keeps the real Core
 * Store alive while this actual bundle activates. No session UI is mounted. */
import {createHash} from "node:crypto";
import {readFile, realpath} from "node:fs/promises";
import path from "node:path";
import {afterEach, expect, it} from "vitest";
import {createRuntimePluginLoader} from "../../src/core/runtime/plugins/loader";
import {getAppRuntime, selectAppRuntime} from "../../src/core/runtime/appRuntime";
import type {ConversationBindingWithProvider} from "../../src/core/public/agentConversations/readConversationBindings";
import {createRuntimePluginWorkbench, type RuntimePluginWorkbench} from "../../src/app/runtime/plugins/runtimePluginWorkbench";
import {selectRuntimePluginSession} from "../../src/app/runtime/plugins/runtimePluginSessionSelection";
import {desktopCoreCapabilities} from "../../src/app/coreCapabilities";

interface CoreQualification {
  readonly schemaVersion: 1;
  readonly pluginId: string;
  readonly packageKey: string;
  readonly packageRoot: string;
  readonly kind: string;
  readonly resourceId: string;
  readonly conversationId: string;
  readonly schemaReady: true;
  readonly scopeChecked: true;
  readonly coreProcessId: number;
  readonly manifestSha256: string;
  readonly entrySha256: string;
  readonly discovery: {readonly listing: unknown; readonly complete: boolean};
  readonly resolution: ConversationBindingWithProvider & {readonly status: "provider"};
}
const reportPath = process.env.RA_SESSION_QUALIFICATION_REPORT;
if (!reportPath || !path.isAbsolute(reportPath)) throw new Error("SESSION_QUALIFICATION_REPORT_REQUIRED");
const qualification: CoreQualification = JSON.parse(await readFile(reportPath, "utf8"));
const contentKey = /^[a-f0-9]{64}$/u;
expect(qualification.schemaVersion).toBe(1);
expect(qualification.schemaReady).toBe(true);
expect(qualification.scopeChecked).toBe(true);
expect(contentKey.test(qualification.packageKey)).toBe(true);
expect(qualification.resolution).toMatchObject({kind: qualification.kind, resourceId: qualification.resourceId,
  status: "provider", provider: {pluginId: qualification.pluginId, packageKey: qualification.packageKey}});
expect(Number.isSafeInteger(qualification.coreProcessId) && qualification.coreProcessId > 1).toBe(true);

const originalRuntime = getAppRuntime(), owners: RuntimePluginWorkbench[] = [];
afterEach(async () => {
  for (const owner of owners.splice(0).reverse()) await owner.dispose();
  selectAppRuntime(originalRuntime);
  localStorage.clear();
});
const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
function coreStillHeld(): void {
  // This only observes our runner-owned PID; it never signals or finds other processes.
  process.kill(qualification.coreProcessId, 0);
}
async function activateActualPackage() {
  coreStillHeld();
  const packageRoot = await realpath(qualification.packageRoot);
  const manifestBytes = await readFile(path.join(packageRoot, "manifest.json"));
  expect(digest(manifestBytes)).toBe(qualification.manifestSha256);
  const manifest: unknown = JSON.parse(manifestBytes.toString());
  if (!manifest || typeof manifest !== "object" || !("entry" in manifest) || typeof manifest.entry !== "string")
    throw new Error("SESSION_QUALIFICATION_FRONTEND_MISSING");
  const entry = path.resolve(packageRoot, manifest.entry);
  expect(entry.startsWith(packageRoot + path.sep)).toBe(true);
  expect(digest(await readFile(entry))).toBe(qualification.entrySha256);
  // No data call is needed for entry registration. An unexpected invocation
  // still fails through the unchanged desktop bridge instead of a fake reply.
  selectAppRuntime({mode: "desktop", storage: localStorage, gateways: {}, dispose() {}});
  let imports = 0;
  const loader = createRuntimePluginLoader({gateway: {discover: async () => qualification.discovery.listing},
    coreCapabilities: desktopCoreCapabilities, importModule: async url => {
      expect(url).toBe(`ra-workbench://app/plugins/${qualification.packageKey}/${manifest.entry}`);
      imports++;
      return await import(/* @vite-ignore */ entry);
    }});
  const loaded = await loader.load();
  expect(imports).toBe(1);
  expect(loaded.plugins).toHaveLength(1);
  expect(loaded.plugins[0]?.packageKey).toBe(qualification.packageKey);
  const workbench = createRuntimePluginWorkbench({storage: localStorage});
  owners.push(workbench);
  workbench.attachNavigation({open: async () => {}, prepareClose: async () => true});
  await workbench.activate(loaded);
  expect(workbench.getSnapshot()).toEqual([expect.objectContaining({pluginId: qualification.pluginId,
    packageKey: qualification.packageKey, state: "ready"})]);
  coreStillHeld();
  return {workbench, loaded};
}

it("qualifies one real combined package only while its Core schema/scope and frontend instance are ready", async () => {
  const {workbench} = await activateActualPackage();
  const selected = selectRuntimePluginSession([qualification.resolution], workbench.views.getSnapshot(), workbench.getSnapshot());
  expect(selected.state).toBe("ready");
  if (selected.state !== "ready") throw new Error("ACTUAL_COMBINED_PACKAGE_NOT_QUALIFIED");
  expect(selected.binding.provider?.packageKey).toBe(qualification.packageKey);
  expect(selected.registration.sessions?.filter(value => value.kind === qualification.kind)).toHaveLength(1);
  expect(selected.registration.sessionOwner?.Runtime).toBeTypeOf("function");
  expect(selected.session.Session).toBeTypeOf("function");
  coreStillHeld();
});

it("does not turn a foreign key, missing contribution or competing contribution into qualification", async () => {
  const {workbench} = await activateActualPackage();
  const views = workbench.views.getSnapshot(), states = workbench.getSnapshot();
  const foreign = {...qualification.resolution, provider: {pluginId: qualification.pluginId, packageKey: "0".repeat(64)}};
  expect(selectRuntimePluginSession([foreign], views, states)).toMatchObject({state: "unavailable", reason: "package_key_mismatch"});
  expect(selectRuntimePluginSession([qualification.resolution], [], states)).toMatchObject({state: "unavailable", reason: "session_missing"});
  expect(selectRuntimePluginSession([qualification.resolution], [...views, ...views], states)).toMatchObject({state: "ambiguous", reason: "multiple_sessions"});
});

it("rechecks current instance state when a delayed observation returns after actual deactivation", async () => {
  const {workbench, loaded} = await activateActualPackage();
  const oldView = workbench.views.getSnapshot()[0];
  let release!: (binding: ConversationBindingWithProvider) => void;
  const delayed = new Promise<ConversationBindingWithProvider>(resolve => {release = resolve;});
  await workbench.deactivate(qualification.pluginId);
  release(qualification.resolution);
  expect(selectRuntimePluginSession([await delayed], workbench.views.getSnapshot(), workbench.getSnapshot()).state).not.toBe("ready");
  await workbench.activate(loaded);
  const next = selectRuntimePluginSession([qualification.resolution], workbench.views.getSnapshot(), workbench.getSnapshot());
  expect(next.state).toBe("ready");
  if (next.state === "ready") expect(next.registration).not.toBe(oldView);
});

it("refuses unresolved legacy metadata without pretending to pair actual split Native/frontend packages", async () => {
  const {workbench} = await activateActualPackage();
  const unresolved = {...qualification.resolution, provider: null};
  expect(selectRuntimePluginSession([unresolved], workbench.views.getSnapshot(), workbench.getSnapshot()))
    .toMatchObject({state: "unavailable", reason: "provider_unavailable"});
  const legacyViews = workbench.views.getSnapshot().map(({sessions: _sessions, sessionOwner: _owner, ...view}) => view);
  expect(selectRuntimePluginSession([qualification.resolution], legacyViews, workbench.getSnapshot()))
    .toMatchObject({state: "unavailable", reason: "session_missing"});
});
