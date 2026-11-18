// Original confirmation commands select the one Native owner and check result variants.
import type {AppStore} from '../storage/index.mts';
import {AiError,AiCommandError} from '../ai/error.mts';
import type {AiOverviewFieldConfirmationDraft,AiOverviewConfirmationUndoDraft,AiPaperReviewConfirmationDraft,AiPaperReviewConfirmationUndoDraft} from '../ai/confirmation-support.mts';
import type {ConfirmationResult} from '../runtime-plugins/literature-paper-confirmation/index.mts';
import type {PaperConfirmationRequestV1} from '@research-assistant/workbench-backend-sdk/paper-confirmation';
export async function executeSelected(store:AppStore,request:PaperConfirmationRequestV1):Promise<ConfirmationResult>{const binding=store.nativeNoteTrace();if(binding!==null)return binding.service.paperConfirmation(store,binding.packageKey,request);throw new AiError('CapabilityUnavailable','literature_library.paper_confirmation');}
function overview(result:ConfirmationResult){if(result.kind!=='overview')throw new AiError('TemporaryUnavailable');return result.value;}
function paper(result:ConfirmationResult){if(result.kind!=='paper')throw new AiError('TemporaryUnavailable');return result.value;}
export async function confirmAiOverviewFields(store:AppStore,draft:AiOverviewFieldConfirmationDraft){try{return overview(await executeSelected(store,{kind:'confirmOverview',draft}));}catch(cause){throw AiCommandError.from(cause);}}
export async function undoAiOverviewConfirmation(store:AppStore,draft:AiOverviewConfirmationUndoDraft){try{return overview(await executeSelected(store,{kind:'undoOverview',draft}));}catch(cause){throw AiCommandError.from(cause);}}
export async function confirmAiPaperReview(store:AppStore,draft:AiPaperReviewConfirmationDraft){try{return paper(await executeSelected(store,{kind:'confirmPaper',draft}));}catch(cause){throw AiCommandError.from(cause);}}
export async function undoAiPaperReviewConfirmation(store:AppStore,draft:AiPaperReviewConfirmationUndoDraft){try{return paper(await executeSelected(store,{kind:'undoPaper',draft}));}catch(cause){throw AiCommandError.from(cause);}}
