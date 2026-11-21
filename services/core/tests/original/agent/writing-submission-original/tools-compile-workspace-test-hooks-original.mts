/** Original compile_workspace.rs cfg(test) fields and both run_owned branches.
 * The subclass uses the same compiler, result validation and cleanup producer. */
import {CompileWorkspaceTools,type CompiledOutput} from '../../../../src/agent/writing-submission/tools/compile-workspace.mts';
import type {Compiler} from '../../../../src/agent/writing-submission/tools/compile-workspace/compiler.mts';
import type {LatexToolchainInfo} from '../../../../src/agent/writing-compile-contracts.mts';
import type {AppStore} from '../../../../src/storage/app-store.mts';
import type {ToolOutput} from '@research-assistant/agent-core/runner';
export interface CompileWorkspaceTestHooks {toolchain: LatexToolchainInfo | null; beforeOutput: (() => void | Promise<void>) | null;}
export function initialTestHooks(): CompileWorkspaceTestHooks {return {toolchain: null, beforeOutput: null};}
export async function selectedToolchain(hooks: CompileWorkspaceTestHooks, compiler: {detect(store: AppStore): Promise<LatexToolchainInfo>}, store: AppStore): Promise<LatexToolchainInfo> {return hooks.toolchain === null ? compiler.detect(store) : structuredClone(hooks.toolchain);}
export async function runBeforeOutput(hooks: CompileWorkspaceTestHooks): Promise<void> {if (hooks.beforeOutput !== null) await hooks.beforeOutput();}
export class OriginalCompileWorkspaceTools extends CompileWorkspaceTools implements CompileWorkspaceTestHooks {
  toolchain:LatexToolchainInfo|null=null;
  beforeOutput:(()=>void|Promise<void>)|null=null;
  static attach(owner:CompileWorkspaceTools):OriginalCompileWorkspaceTools {
    return new OriginalCompileWorkspaceTools(owner.store,owner.record,owner.binding,owner.workspace,
      owner.receipt,owner.contextSnapshotId,owner.scope,owner.manifestHash,owner.registry,owner.compilerSource,owner.nativeCompiler);
  }
  override clone():OriginalCompileWorkspaceTools {
    const clone=OriginalCompileWorkspaceTools.attach(super.clone());
    clone.toolchain=this.toolchain===null?null:structuredClone(this.toolchain);
    clone.beforeOutput=this.beforeOutput;
    return clone;
  }
  protected override detectedToolchain(compiler:Compiler):Promise<LatexToolchainInfo> {
    return selectedToolchain(this,compiler,this.store);
  }
  protected override async finishCompiledOutput(output:CompiledOutput):Promise<ToolOutput> {
    await runBeforeOutput(this);
    return super.finishCompiledOutput(output);
  }
}
