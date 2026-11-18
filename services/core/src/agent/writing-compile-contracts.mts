// Original agent/writing_compile_contracts.rs, c54f796: values/ports only; validation and execution keep their owners.
export type {CompileArtifact, CompileDiagnostic, CompileRun, LatexTool, LatexToolchainInfo} from '@research-assistant/workbench-backend-sdk/writing-compile';
export {CompileArtifactSerde, CompileDiagnosticSerde, CompileRunSerde, LatexToolSerde, LatexToolchainInfoSerde} from '@research-assistant/workbench-backend-sdk/writing-compile';
export interface SynctexRunContext {manuscriptId: string; rootPath: string; toolchainJson: string; inputManifestHash: string}
/** Opaque validated relative OS path; original formal run identity remains an unnormalized string. */
export interface FormalSynctexRequest {runId: string; relativePath: string | Buffer; line: number; column: number}
/** Original macOS-only process recipe boundary, not process permission. */
export interface LatexWorkspaceCompileRequest {rootPath: string; engine: string; draft: boolean; stopOnFirstError: boolean; fromScratch: boolean; outputDirectory: string}
export interface LatexWorkspaceCompileRecipe {program: string; arguments: readonly (string | Buffer)[]; path: string; readOnly: readonly string[]}
