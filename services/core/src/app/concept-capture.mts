// Original capture command selects the explicit Native binding.
import type {AppStore} from '../storage/index.mts';
import {AiError} from '../ai/error.mts';
import {CaptureCommandError} from '../ai/knowledge-contracts.mts';
import type {ConceptCaptureDraft,ConceptCaptureResult} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/capture';
export async function captureConceptUsage(store:AppStore,draft:ConceptCaptureDraft):Promise<ConceptCaptureResult>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.captureConcept(store,binding.packageKey,draft);}catch(cause){throw CaptureCommandError.from(cause);}}throw CaptureCommandError.from(new AiError('CapabilityUnavailable','literature_library.concepts'));}
