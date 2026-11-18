/** Exact original compile_workspace.rs cfg(test) fields/defaults and two run_owned hook branches. Test-build attachment remains pending. */
import type {LatexToolchainInfo} from '../../../../src/agent/writing-compile-contracts.mts'; import type {AppStore} from '../../../../src/storage/app-store.mts';
export interface CompileWorkspaceTestHooks {toolchain: LatexToolchainInfo | null; beforeOutput: (() => void | Promise<void>) | null;}
export function initialTestHooks(): CompileWorkspaceTestHooks {return {toolchain: null, beforeOutput: null};}
export async function selectedToolchain(hooks: CompileWorkspaceTestHooks, compiler: {detect(store: AppStore): Promise<LatexToolchainInfo>}, store: AppStore): Promise<LatexToolchainInfo> {return hooks.toolchain === null ? compiler.detect(store) : structuredClone(hooks.toolchain);}
export async function runBeforeOutput(hooks: CompileWorkspaceTestHooks): Promise<void> {if (hooks.beforeOutput !== null) await hooks.beforeOutput();}
