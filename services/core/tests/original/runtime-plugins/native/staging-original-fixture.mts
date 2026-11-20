/** Original staging/tests.rs parent/canonical/input and OwnedChild bodies. */
import assert from'node:assert/strict';import fs from'node:fs/promises';import path from'node:path';import{spawn,type ChildProcess}from'node:child_process';import{MessageChannel}from'node:worker_threads';
import type{StagingSession}from'../../../../src/runtime-plugins/native/staging.mts';import{TempDir}from'./package-original-fixture.mts';import type{TestContext}from'node:test';
import {fileURLToPath} from 'node:url';
export const NAMESPACE='research-assistant-native-v1',OWNER='owner.lock';
export const parent=(t:TestContext)=>TempDir.create(t);export const canonical=(parent:TempDir)=>fs.realpath(parent.path);
export async function input(session:StagingSession):Promise<string>{const directory=await fs.mkdtemp(path.join(session.path(),'research-native-input-'));await fs.chmod(directory,0o700);await fs.writeFile(path.join(directory,'synthetic-input.json'),Buffer.from('synthetic only'));return directory;}
export class OwnedChild implements AsyncDisposable{
 readonly result:Promise<{code:number|null;signal:NodeJS.Signals|null}>;
 constructor(readonly process:ChildProcess){this.result=new Promise((resolve,reject)=>{process.once('error',reject);process.once('close',(code,signal)=>resolve({code,signal}));});this.result.catch(()=>undefined);}
 async[Symbol.asyncDispose]():Promise<void>{try{this.process.kill('SIGKILL');}catch{/* Original Drop ignores kill errors. */}try{await this.result;}catch{/* Original Drop ignores wait errors. */}}
}
export function spawnOwner(parent:string):OwnedChild{const environment:NodeJS.ProcessEnv={...process.env,RESEARCH_ASSISTANT_STAGING_TEST_PARENT:parent};delete environment.NODE_TEST_CONTEXT;const entry=fileURLToPath(new URL('./staging-original.test.mts',import.meta.url));return new OwnedChild(spawn(process.execPath,['--experimental-transform-types','--test','--test-isolation=none','--test-name-pattern','^owner_process_fixture$',entry],{env:environment,stdio:['ignore','ignore','inherit']}));}
/** A parked Node event source replaces thread::park; SIGKILL bypasses all cleanup. */
export async function parkOwner():Promise<never>{const channel=new MessageChannel();channel.port1.on('message',()=>{});channel.port1.ref();try{return await new Promise<never>(()=>{});}finally{channel.port1.close();channel.port2.close();}}
