// Original git.rs/git_workspace_commands.rs helpers. Git is invoked only when an explicit test runs.
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';import {writeFileSync,mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import type {TestContext} from 'node:test';
export {db,id,nil,from,to,wire,record,array,kind} from '../history-control-original/fixture.mts';
// Original tempfile lives outside the application checkout, so an empty directory cannot inherit its Git repository.
export function temporary(t:TestContext):string{const root=mkdtempSync(join(tmpdir(),'ra-git-lifecycle-'));t.after(()=>rmSync(root,{recursive:true,force:true}));return root;}
export function git(directory:string,args:readonly string[]):void{execFileSync('git',args,{cwd:directory,stdio:['ignore','pipe','pipe']});}
export function repo(t:TestContext):string{const directory=temporary(t);git(directory,['init','--initial-branch=main']);git(directory,['config','user.name','Test']);git(directory,['config','user.email','test@example.com']);writeFileSync(join(directory,'main.tex'),'x');git(directory,['add','main.tex']);git(directory,['commit','-m','initial']);return directory;}

import type {Database} from '../../../../src/data-interface/database.mts';
// Original cfg(test) Database::benchmark_snapshot, through the same paired owner.
export async function benchmarkSnapshot(db:Database){assert.ok(db.owner);return db.owner.inspect();}
