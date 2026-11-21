// Original compaction_hook_commands/tests.rs Fixture, text, approve, scope and identity helpers.
import {mkdirSync,writeFileSync,realpathSync} from 'node:fs';import {join} from 'node:path';import type {TestContext} from 'node:test';import {openFixtureConnection} from '../sqlite-fixture-owner.mts';
import {AppStore} from '../../../../src/storage/index.mts';import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {HookConsentService,Host,type Scope,type HandlerReview,type ApproveRequest} from '../../../../src/agent/compaction-hook-commands.mts';import {temporary} from './fixture.mts';
export const scope=():Scope=>({host:Host.Notes,model:{providerId:'fixture',modelId:'model',revision:'v1'}}),handlerId='00000000-0000-0000-0000-000000000012';
export class Fixture{
  private constructor(readonly directory:string,readonly store:AppStore,readonly service:HookConsentService){}
  static async create(t:TestContext){const directory=realpathSync(temporary(t)),db=await openFixtureConnection(join(directory,'native.sqlite'));await migrate(db);const store=(await AppStore.forTest(db,join(directory,'objects')));mkdirSync(join(store.agentConfigurationDirectory(),'agent'),{recursive:true});const result=new Fixture(directory,store,HookConsentService.fromAppStore(store));result.write(true);return result;}
  text(enabled:boolean){return`schema_version=1\n[[handlers]]\nid='00000000-0000-0000-0000-000000000012'\nstage='pre_compact'\nenabled=${enabled}\nprogram='/bin/sh'\ndirectory='${this.service.root}'\narguments=['-c', 'touch must-not-execute']\nenvironment={FIXTURE_ENV='private-fixture'}\ntimeout_ms=2000\nmax_output_bytes=1024\n`;}
  write(enabled:boolean){writeFileSync(join(this.service.root,'agent/hooks.toml'),this.text(enabled));}
  approve(review:HandlerReview,scope:Scope):ApproveRequest{return{scope,handler_id:review.handler_id,expected_revision:review.revision,fingerprint:review.fingerprint};}
}
