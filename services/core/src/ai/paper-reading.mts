// Original core/ai/paper_reading.rs, Workbench c54f796; test-only SSE fixture helper is deferred.
import {AiError} from './error.mts';
import type {ConceptRetrievalError} from './knowledge-contracts.mts';
import type {LlmProviderConfig} from './model.mts';
import {capabilitiesFor} from './provider/index.mts';
import {providerMessageRoleName,type ProviderInput,type ProviderImage,type ProviderMessage} from './paper-reading-provider-input.mts';
export type {ProviderInput,ProviderImage,ProviderMessage,ProviderMessageRole} from './paper-reading-provider-input.mts';
export type {VisionGenerationResponse} from './generation-contracts.mts';
const CHATGPT_BASE_INSTRUCTIONS='You are a bounded research-paper reading assistant.',CHATGPT_DEVELOPER_INSTRUCTIONS="Return only the answer to the user's final message.";
export function conceptRetrievalAiError(error:ConceptRetrievalError):AiError{return ['InvalidInput','NotFound','Expired','QueryMismatch','AlreadyConsumed'].includes(error.kind)?new AiError('InvalidInput',String(error)):new AiError('TemporaryUnavailable');}
type ContentPart={type:'text';text:string}|{type:'image_url';image_url:{url:string}};
export function lowerOpenaiCompatibleContent(text:string,images:readonly ProviderImage[]):ContentPart[]{const content:ContentPart[]=[{type:'text',text}];for(const image of images)content.push({type:'text',text:image.contextText},{type:'image_url',image_url:{url:image.dataUrl}},{type:'text',text:`[${image.contextItemId}]`});return content;}
export function buildOpenaiCompatibleRequest(modelId:string,jsonResponse:boolean,stream:boolean,input:ProviderInput){const messages:{role:string;content:ContentPart[]}[]=[];if(input.systemText!==null)messages.push({role:'system',content:[{type:'text',text:input.systemText}]});for(const message of input.messages)messages.push({role:providerMessageRoleName(message.role),content:lowerOpenaiCompatibleContent(message.text,message.images)});return {model:modelId,messages,...(jsonResponse?{response_format:{type:'json_object'}}:{}),stream,...(stream?{stream_options:{include_usage:true}}:{})};}
export function providerRequestDebugRecord(provider:LlmProviderConfig,modelId:string,jsonResponse:boolean,stream:boolean,input:ProviderInput):unknown {if(provider.protocol==='openai-compatible')return buildOpenaiCompatibleRequest(modelId,jsonResponse,stream,input);return {protocol:'chatgpt-responses',model:modelId,stream,baseInstructions:CHATGPT_BASE_INSTRUCTIONS,developerInstructions:CHATGPT_DEVELOPER_INSTRUCTIONS,messages:input.messages.map(message=>({role:providerMessageRoleName(message.role),content:lowerCodexDebugContent(message)}))};}
function lowerCodexDebugContent(message:ProviderMessage):unknown[]{const content:unknown[]=[{type:'text',text:message.text}];for(const image of message.images)content.push({type:'text',text:image.contextText},{type:'image',detail:'high',url:image.dataUrl},{type:'text',text:`[${image.contextItemId}]`});return content;}
export function providerSupportsStreaming(provider:LlmProviderConfig):boolean{return provider.protocol==='codex-cli'||provider.protocol==='openai-compatible'&&(capabilitiesFor(provider.providerId)?.supportsStreaming??false);}
