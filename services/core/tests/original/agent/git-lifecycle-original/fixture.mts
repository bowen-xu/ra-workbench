// Original git.rs/git_workspace_commands.rs helpers. Git is invoked only when an explicit test runs.
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';import {writeFileSync} from 'node:fs';import {join} from 'node:path';import type {TestContext} from 'node:test';
export {temporary} from '../process-original/fixture.mts';export {db,id,nil,from,to,wire,record,array,kind} from '../history-control-original/fixture.mts';
import {temporary} from '../process-original/fixture.mts';
export function git(directory:string,args:readonly string[]):void{execFileSync('git',args,{cwd:directory,stdio:['ignore','pipe','pipe']});}
export function repo(t:TestContext):string{const directory=temporary(t);git(directory,['init','--initial-branch=main']);git(directory,['config','user.name','Test']);git(directory,['config','user.email','test@example.com']);writeFileSync(join(directory,'main.tex'),'x');git(directory,['add','main.tex']);git(directory,['commit','-m','initial']);return directory;}
