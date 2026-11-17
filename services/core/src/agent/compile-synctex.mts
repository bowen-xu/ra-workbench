// Original compile_synctex.rs fixed operations for already identity-checked artifacts.
import type {writing_compile} from '@research-assistant/workbench-backend-sdk';
export type SynctexPdfLocation=writing_compile.SynctexPdfLocation;
export type SynctexSourceLocation=writing_compile.SynctexSourceLocation;
export interface AgentCompileSynctexQuery{toolchainJson:string;runtimeHome:string;snapshot:string;outputDirectory:string;pdf:string}
export interface AgentCompileSynctex{prepareToolchain(rootPath:string,runtimeHome:string):Promise<string>;forward(query:AgentCompileSynctexQuery,path:string,line:number,column:number):Promise<SynctexPdfLocation[]>;inverse(query:AgentCompileSynctexQuery,page:number,x:number,y:number):Promise<SynctexSourceLocation[]>}
