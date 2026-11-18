// Original core/runtime_plugins/writing_projects/compile/workspace_recipe.rs, Workbench c54f796.
import {realpath,access} from 'node:fs/promises';
import {dirname,relative} from 'node:path';
import type {LatexToolchainInfo,EngineArgument,Flag} from '@research-assistant/workbench-backend-sdk/writing-compile';
import {engineArgument,flagArgument} from '@research-assistant/workbench-backend-sdk/writing-compile';
import type {LatexWorkspaceCompileRequest,LatexWorkspaceCompileRecipe} from '../../../agent/writing-compile-contracts.mts';
import {WritingError} from '../../../agent/writing-error.mts';
import * as tools from './tools.mts';
export async function program(toolchain:LatexToolchainInfo):Promise<string>{try{return await realpath(tools.executable(toolchain,'latexmk'));}catch{throw new WritingError('ToolchainUnavailable');}}
export async function assemble(program:string,toolchain:LatexToolchainInfo,request:LatexWorkspaceCompileRequest,engine:EngineArgument,flags:readonly Flag[]):Promise<LatexWorkspaceCompileRecipe>{return {program,arguments:['-norc',engineArgument(engine),'-interaction=nonstopmode','-file-line-error','-synctex=1','-latexoption=-no-shell-escape',`-outdir=${request.outputDirectory}`,`-auxdir=${request.outputDirectory}`,...flags.map(flagArgument),request.rootPath],path:tools.compilePath(toolchain),readOnly:await toolchainReadRoots(toolchain)};}
const within=(path:string,root:string)=>path===root||!relative(root,path).startsWith('..');
export async function toolchainReadRoots(toolchain:LatexToolchainInfo):Promise<string[]>{const roots=new Set<string>();for(const tool of toolchain.tools){if(tool.path===null)continue;let path;try{path=await realpath(tool.path);}catch{throw new WritingError('ToolchainUnavailable');}const parent=dirname(path);if(!['/usr','/bin','/System'].some(root=>within(parent,root)))roots.add(parent);}for(const candidate of ['/usr/local/texlive','/Library','/usr']){try{await access(candidate);}catch{continue;}try{roots.add(await realpath(candidate));}catch{throw new WritingError('ToolchainUnavailable');}}if(roots.size>32)throw new WritingError('ToolchainUnavailable');return [...roots].sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)));}
