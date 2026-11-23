// Original system_documents/registry.rs. Closed source addresses never grant arbitrary files.
import {address} from '@research-assistant/agent-core/text-patch';
import {Template} from '@research-assistant/agent-core/prompt-template';
import {parseDocument} from '../agent/skills.mts';
import {EMBEDDED} from './embedded.mts';
export interface Definition{readonly id:string;readonly assetPath:string;readonly name:string;readonly workflow:string;readonly skillPath:string|null;readonly embedded:string}
function skill(id:keyof typeof EMBEDDED,name:string,workflow:string,path:string):Definition{return {id,assetPath:`skills/${path}`,name,workflow,skillPath:`.agents/skills/${path}`,embedded:EMBEDDED[id]};}
export const DEFINITIONS:readonly Definition[]=[
{id:'structured-task',assetPath:'prompts/structured-task.md',name:'阅读任务提示词.md',workflow:'shared',skillPath:null,embedded:EMBEDDED['structured-task']},
{id:'structured-reading-contract',assetPath:'prompts/structured-reading-contract.md',name:'结构化阅读格式.md',workflow:'reading',skillPath:null,embedded:EMBEDDED['structured-reading-contract']},
skill('generate-paper-portrait','文献画像技能 · SKILL.md','portrait','generate-paper-portrait/SKILL.md'),
skill('edit-structured-resources','结构化资源技能 · SKILL.md','shared','edit-structured-resources/SKILL.md'),
skill('portrait-reference','画像格式 · portrait.md','portrait','edit-structured-resources/references/portrait.md'),
skill('reading-reference','阅读格式 · reading.md','reading','edit-structured-resources/references/reading.md'),
skill('templates-reference','模板格式 · templates.md','shared','edit-structured-resources/references/templates.md')];
export function definition(id:string){const value=DEFINITIONS.find(item=>item.id===id);if(!value)throw new Error('内置文档不存在');return value;}
export function idFromPath(path:string){
  // Segment boundaries belong to the closed registry namespace. The shared
  // source-address parser decodes percent escapes by design, but an encoded
  // slash/backslash must not turn an unregistered segment into a built-in
  // document alias.
  if (/%(?:2f|5c)/iu.test(path)) throw new Error('找不到文件对象');
  const parts=address.parse(path);if(parts[0]!=='agents')throw new Error('找不到文件对象');const value=DEFINITIONS.find(item=>item.assetPath===parts.slice(1).join('/'));if(!value)throw new Error('找不到文件对象');return value.id;
}
export function path(id:string){return address.object('agents',definition(id).assetPath.split('/'));}
export function validate(id:string,text:string){definition(id);if(text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu,'')===''||Buffer.byteLength(text)>131072||text.includes('\0'))throw new Error('内置文档需为非空 UTF-8 文本，最多 128 KiB');if(id==='generate-paper-portrait'||id==='edit-structured-resources'){const d=definition(id);let parsed;try{parsed=parseDocument('application',d.skillPath!,id,Buffer.from(text));}catch{throw new Error('技能元数据无效，请保留 name 与 description');}if(parsed.descriptor.name!==id)throw new Error('不能修改内置技能的 name 标识');}if(id==='structured-task'||id==='structured-reading-contract'){const template=Template.parse(text);try{template.render(id==='structured-task'?[['task',''],['contract',''],['preferences','']]:[['schema','']]);}catch(cause){throw new Error(`请保留提示词变量：${cause instanceof Error?cause.message:String(cause)}`);}}}
