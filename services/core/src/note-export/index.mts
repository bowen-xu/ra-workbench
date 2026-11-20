// Original note_export/mod.rs lifecycle; platform printing now lives in its isolated Electron worker.
import {spawn,type ChildProcess} from 'node:child_process';
import {stat,mkdtemp,rm} from 'node:fs/promises';
import {isAbsolute,extname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir,release} from 'node:os';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {NoteExportAssetReader} from '../notes/export-assets.mts';
import {NoteExportJobs,type ExportJob} from './jobs.mts';
import {pack,publish,type ExportInput,type NoteExportApplication} from './pack.mts';
export {NoteExportJobs};export {ExportInputSerde,ResourceSerde} from './pack.mts';export type {ExportInput,Resource} from './pack.mts';
export type Format='pdf'|'html';
export const FormatSerde=defineSerde<Format>({kind:'enum',variants:[{name:'pdf',shape:{kind:'unit'},unit:true},{name:'html',shape:{kind:'unit'},unit:true}]});
export interface Capabilities{pdf:boolean;html:boolean}
export const CapabilitiesSerde = defineSerde<Capabilities>({kind: 'struct', denyUnknown: false, fields: {
  pdf: {shape: {kind: 'bool'}}, html: {shape: {kind: 'bool'}},
}});
export function rendererPath(){try{return fileURLToPath(new URL('./native-pdf.mjs',import.meta.url));}catch(cause){throw new Error(`NOTE_PDF_RENDERER_PATH：${String(cause)}`);}}
export function platformSupportsPdf(){return process.platform==='darwin'&&Number(release().split('.')[0])>=20;}
export async function noteDocumentExportCapabilities():Promise<Capabilities>{let exists=false;try{exists=(await stat(rendererPath())).isFile();}catch{}return {pdf:platformSupportsPdf()&&exists,html:true};}
export function beginNoteDocumentExport(jobs:NoteExportJobs,jobId:string){jobs.begin(jobId);}
export function cancelNoteDocumentExport(jobs:NoteExportJobs,jobId:string){return jobs.cancel(jobId);}
export function releaseNoteDocumentExport(jobs:NoteExportJobs,jobId:string){jobs.release(jobId);}
export async function waitRenderer(child:ChildProcess,job:ExportJob){
 const stderr:Buffer[]=[];let length=0;const diagnostics=new Promise<void>(resolve=>{if(!child.stderr){resolve();return;}child.stderr.on('data',(chunk:Buffer)=>{if(length<8192){const part=chunk.subarray(0,8192-length);stderr.push(part);length+=part.length;}});child.stderr.once('end',resolve);child.stderr.once('error',resolve);});
 let onCancel:()=>void=()=>{};const cancellation=new Promise<'cancelled'>(resolve=>{onCancel=()=>resolve('cancelled');job.cancelled.addEventListener('abort',onCancel,{once:true});if(job.cancelled.aborted)onCancel();});
 const waited=new Promise<{code:number|null;signal:NodeJS.Signals|null}>((resolve,reject)=>{child.once('error',cause=>reject(new Error('NOTE_PDF_RENDERER_WAIT：'+cause.message)));child.once('exit',(code,signal)=>resolve({code,signal}));if(child.exitCode!==null||child.signalCode!==null)resolve({code:child.exitCode,signal:child.signalCode});});
 try{const result=await Promise.race([cancellation,waited]);if(result==='cancelled'){child.kill('SIGKILL');await waited.catch(()=>{});child.stderr?.destroy();throw new Error('NOTE_EXPORT_CANCELLED：导出已停止。');}let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([diagnostics,new Promise<void>(resolve=>{timer=setTimeout(()=>{child.stderr?.destroy();resolve();},2000);})]);}finally{if(timer)clearTimeout(timer);}job.check();if(result.code!==0){const safe=Buffer.concat(stderr).toString('utf8').split(/\r?\n/u).find(line=>line.startsWith('NOTE_'));throw new Error(safe??('NOTE_PDF_RENDER_FAILED：原生排版进程退出（'+(result.signal===null?'exit status: '+result.code:'signal: '+result.signal)+'）。'));}}finally{job.cancelled.removeEventListener('abort',onCancel);}}
export async function renderNative(input:string,output:string,job:ExportJob){if(!platformSupportsPdf())throw new Error('NOTE_PDF_PLATFORM_UNAVAILABLE：此平台尚无原生 PDF 导出。');job.check();let available=false;try{available=(await stat(rendererPath())).isFile();}catch{}if(!available)throw new Error('NOTE_PDF_RENDERER_MISSING：应用缺少原生 PDF 渲染组件。');const environment={...process.env};delete environment.ELECTRON_RUN_AS_NODE;let child:ChildProcess;try{child=spawn(process.execPath,[rendererPath(),input,output],{stdio:['ignore','ignore','pipe'],env:environment});}catch(cause){throw new Error(`NOTE_PDF_RENDERER_START：${String(cause)}`);}await waitRenderer(child,job);}
export async function runNoteDocumentExport(app:NoteExportApplication,assets:NoteExportAssetReader,jobs:NoteExportJobs,jobId:string,destination:string,format:Format,input:ExportInput){const job=jobs.get(jobId);job.claim();let operationError:unknown;try{await runExport(app,assets,job,destination,format,input);}catch(cause){operationError=cause;}let releaseError:unknown;try{jobs.release(jobId);}catch(cause){releaseError=cause;}if(operationError!==undefined)throw operationError;if(releaseError!==undefined)throw releaseError;}
export async function runExport(app:NoteExportApplication,assets:NoteExportAssetReader,job:ExportJob,destination:string,format:Format,input:ExportInput){if(format==='pdf'&&!platformSupportsPdf())throw new Error('NOTE_PDF_PLATFORM_UNAVAILABLE：此平台尚无原生 PDF 导出。');if(!isAbsolute(destination)||extname(destination).slice(1).replace(/[A-Z]/gu,c=>c.toLowerCase())!==format)throw new Error('NOTE_EXPORT_DESTINATION_INVALID：保存路径或扩展名无效。');let directory:string;try{directory=await mkdtemp(join(tmpdir(),'note-export-'));}catch(cause){throw new Error(`NOTE_EXPORT_TEMPORARY_IO：${String(cause)}`);}try{const html=join(directory,'document.html'),pdf=join(directory,'document.pdf');await pack(app,assets,input,html,job);job.check();let source=html;if(format==='pdf'){await renderNative(html,pdf,job);source=pdf;}await publish(source,destination,format,job);}finally{await rm(directory,{recursive:true,force:true});}}
