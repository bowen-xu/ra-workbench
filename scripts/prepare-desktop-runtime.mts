import {prepareCodexRuntime} from "./prepare-codex-runtime.mts";
import {prepareDoclingRuntime} from "./prepare-docling-runtime.mts";
import {prepareSemanticEngine} from "./prepare-semantic-engine.mts";

/** Prepare the Workbench-owned runtime resources required by Tauri's manifest. */
export function prepareDesktopRuntime({root = process.cwd(), environment = process.env} = {}) {
  prepareCodexRuntime(root);
  prepareSemanticEngine({root, profile: "debug", environment});
  prepareDoclingRuntime({root, environment});
}
