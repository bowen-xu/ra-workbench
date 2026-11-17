// Original optional host-only contributor over the already built and approved notes client.
import type {McpRuntime} from '../mcp-runtime.mts';
export async function threadHint(runtime:McpRuntime,conversation:string){const adapter=runtime.adapters.find(tool=>tool.serverId()==='notes'&&tool.isApproved());if(!adapter)return null;try{return await adapter.threadHint(conversation);}catch{return null;}}
