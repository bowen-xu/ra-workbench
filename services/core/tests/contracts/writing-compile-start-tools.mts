import type {LatexTool} from '@research-assistant/workbench-backend-sdk/writing-compile';
/** Only system tool discovery is replaced; production process/path/recipe owners remain in use. */
const sources=new Map<string,()=>Promise<readonly LatexTool[]>>();
export function provide(directory:string,source:()=>Promise<readonly LatexTool[]>){sources.set(directory,source);return()=>sources.delete(directory);}
export async function inspect(directory:string):Promise<readonly LatexTool[]>{const source=sources.get(directory);if(source===undefined)throw new Error('unconfigured tool discovery fixture');return source();}
