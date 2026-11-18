// Original core/runtime_plugins/writing_projects/context/response.rs, Workbench c54f796.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {ContextInput,ContextDecision} from '@research-assistant/workbench-backend-sdk/writing-context';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
export function matchesContext(input:ContextInput,decision:ContextDecision):boolean {
  if(decision.phase==='rejected'||input.phase==='validate'&&decision.phase==='validated'||input.phase==='project'&&decision.phase==='projectAccepted'||input.phase==='registered'&&decision.phase==='registered')return true;
  if(input.phase==='currentFile'&&decision.phase==='currentFile'){const file=decision.request.files[0],value=input.rows.rows[0]?.[0];return decision.request.manuscriptId===input.manuscriptId&&decision.request.files.length===1&&file?.relativePath===input.relativePath&&file.buffer===null&&file.selection===null&&input.rows.rows[0]?.length===1&&value?.kind==='text'&&value.value===file.expectedDiskSha256;}
  if(input.phase==='materialize'&&decision.phase==='materialized'){const full=input.file.buffer?.text??input.disk,source=decision.source;let anchor;try{anchor=source.anchor===null?null:decodeJsonValue(Buffer.from(source.anchor));}catch{anchor=null;}const expected={manuscriptId:input.manuscriptId,diskSha256:input.diskHash,bufferRevision:input.file.buffer?.revision??null,startUtf16:input.file.selection?.startUtf16??null,endUtf16:input.file.selection?.endUtf16??null},used=input.usedBytes+BigInt(Math.max(Buffer.byteLength(input.disk),Buffer.byteLength(full)));return source.kind==='manuscript'&&source.resourceId===input.file.relativePath&&source.revision===`sha256:${hash(full)}`&&source.sourceId===`writing:${hash(`${input.manuscriptId}/${input.file.relativePath}`)}`&&Buffer.byteLength(source.text)<=Buffer.byteLength(full)&&used<=18446744073709551615n&&used===decision.usedBytes&&isJsonObject(anchor)&&Object.entries(expected).every(([key,value])=>isDeepStrictEqual(anchor[key],value));}
  return false;
}
