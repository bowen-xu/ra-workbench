// Original latest-portrait route; Core retains run history and response decoding.
import type {AppStore} from '../storage/index.mts';
import {AiError,AiCommandError} from '../ai/error.mts';
export async function getLatestPaperPortraitRun(store:AppStore,paperId:string){const binding=store.nativeNoteTrace();if(binding!==null)return binding.service.latestPortraitRun(store,binding.packageKey,paperId);throw AiCommandError.from(new AiError('CapabilityUnavailable','literature_library.paper_portrait_history'));}
