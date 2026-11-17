// Original workspace_compile.rs statically selected operations; these values grant no process/SQL permission.
import type {CompileDiagnostic,LatexToolchainInfo,LatexWorkspaceCompileRequest,LatexWorkspaceCompileRecipe} from './writing-compile-contracts.mts';
export interface WritingWorkspaceCompileSource{detect(rootPath:string,runtimeHome:string):Promise<LatexToolchainInfo>;recipe(toolchain:LatexToolchainInfo,request:LatexWorkspaceCompileRequest):LatexWorkspaceCompileRecipe;diagnostics(output:string):CompileDiagnostic[]}
