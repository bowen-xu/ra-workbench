import {Error as IndexError} from '../runtime-plugins/literature-index/failure.mts';
// Original settings write and optional index backfill share one borrowed guard and partial-write order.
import type {AppStore} from '../storage/index.mts';
import type {JsonCredentialStore} from '../ai/credential.mts';
import {saveIn,type AiProviderSettingsDraft} from '../ai/embedding-settings.mts';
import {AiCommandError} from '../ai/error.mts';
export function saveAiProviderSettings(store:AppStore,credentials:JsonCredentialStore,draft:AiProviderSettingsDraft){return saveSelected(store,credentials,draft);}
export async function saveSelected(store:AppStore,credentials:JsonCredentialStore,draft:AiProviderSettingsDraft){let db;try{db=await store.connection();}catch(cause){throw commandError(AiCommandError.from(cause));}try{let settings;try{settings=await saveIn(db.raw,credentials,draft);}catch(cause){throw commandError(AiCommandError.from(cause));}if(settings.providerId==='qwen-embedding'&&settings.enabled){const binding=store.nativeNoteTrace();if(binding!==null){try{await binding.service.semanticIndexBackfillIn(db.raw,binding.packageKey);}catch(cause){if(!(cause instanceof IndexError))throw cause;throw cause.intoWire('provider-backfill',null);}return settings;}}return settings;}finally{await db.close();}}
function commandError(error:AiCommandError){return error.toJSON();}
