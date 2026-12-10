// @vitest-environment happy-dom
import {expect, it, vi} from "vitest";
import {getAppRuntime, selectAppRuntime} from "../runtime/appRuntime";
import {createTestNamespacedStorage} from "../runtime/testing/createTestNamespacedStorage";
import {registerStoragePersistence} from "../runtime/storagePersistence";
import {freezeNewPreviewOwnerIntent, NATIVE_PREVIEW_OWNER_CAPABILITY} from "../runtime/nativePreviewOwnerIntent";
import type {NativeAgentPreview} from "../runtime/nativeAgentPreview";
import {invokeAgentCommand} from "./agentGateway";
import {agentContextGateway} from "./agentContextGateway";

const conversationId = "11111111-1111-4111-8111-111111111111";
const requestId = "22222222-2222-4222-8222-222222222222";
const fixtureId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function createBackingStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

it("uses the frozen owner through production gateways after reopening", async () => {
  const previous = getAppRuntime(), prefix = `owner-gateway-${crypto.randomUUID()}:`;
  const backing = createBackingStorage();
  const storage = createTestNamespacedStorage(backing, prefix);
  registerStoragePersistence(storage, {backend:"IndexedDB",pending:false,error:undefined,resetting:false,
    flush:async()=>{},retry:async()=>{},reset:async()=>{},subscribe:()=>()=>{},close:()=>{}});
  const preview = {bootstrap:{generation:"generation",supported:[NATIVE_PREVIEW_OWNER_CAPABILITY]},
    snapshotConversationOwner:()=>({generation:"generation",fixtureId}), invoke:vi.fn(async (_command:string, args:unknown) => ({schemaVersion:1,status:"missing",generation:"generation",...(args as {request:{conversationId:string; requestId:string}}).request}))} as unknown as NativeAgentPreview;
  await freezeNewPreviewOwnerIntent(preview,storage,conversationId,requestId);
  const reopened = createTestNamespacedStorage(backing,prefix);
  registerStoragePersistence(reopened, {backend:"IndexedDB",pending:false,error:undefined,resetting:false,
    flush:async()=>{},retry:async()=>{},reset:async()=>{},subscribe:()=>()=>{},close:()=>{}});
  const failure = new Error("transport reached");
  const invoke = vi.fn().mockRejectedValue(failure);
  selectAppRuntime({mode:"preview", storage:reopened, gateways:{},nativeAgentPreview:preview,invoke,dispose(){}});
  try {
    const independent = {conversationId, requestId, text:"test", resources:[]};
    await expect(agentContextGateway.prepare(independent)).rejects.toBe(failure);
    expect(invoke).toHaveBeenCalledWith("agent_prepare_context_submission", {request:independent}, {previewOwnerIntent:{conversationId,fixtureId}});
    await expect(invokeAgentCommand("agent_prepare_context_submission", {request:independent})).rejects.toBe(failure);
    expect(invoke).toHaveBeenLastCalledWith("agent_prepare_context_submission", {request:independent}, {previewOwnerIntent:{conversationId,fixtureId}});
    const calls = invoke.mock.calls.length;
    await expect(agentContextGateway.prepare({...independent, requestId:fixtureId})).rejects.toThrow("agent_preview_owner_intent_missing");
    expect(invoke).toHaveBeenCalledTimes(calls);
    const unknown = {...independent, requestId:fixtureId};
    await expect(invokeAgentCommand("agent_read_context_submission_prepare_status", {request:unknown})).rejects.toBe(failure);
    expect(invoke).toHaveBeenLastCalledWith("agent_read_context_submission_prepare_status", {request:unknown});
  } finally {selectAppRuntime(previous); reopened.clear();}
});

it("recovers a cold request owner from native proof before sending it through the production gateway", async () => {
  const previous=getAppRuntime(),storage=createTestNamespacedStorage(createBackingStorage(),`owner-cold-${crypto.randomUUID()}:`);
  const request={conversationId, requestId, text:"test", resources:[]};
  let finish!:()=>void;
  registerStoragePersistence(storage,{backend:"IndexedDB",pending:false,error:undefined,resetting:false,
    flush:()=>new Promise<void>(resolve=>{finish=resolve;}),retry:async()=>{},reset:async()=>{},subscribe:()=>()=>{},close:()=>{}});
  const lookup=vi.fn(async()=>({schemaVersion:1,status:"found",generation:"g",conversationId,requestId,fixtureId}));
  const preview={bootstrap:{generation:"g",supported:[NATIVE_PREVIEW_OWNER_CAPABILITY]},invoke:lookup} as unknown as NativeAgentPreview;
  const failure=new Error("business reached"),invoke=vi.fn().mockRejectedValue(failure);
  selectAppRuntime({mode:"preview",storage,gateways:{},nativeAgentPreview:preview,invoke,dispose(){}});
  try {
    const work=agentContextGateway.prepare(request);
    await vi.waitFor(()=>expect(lookup).toHaveBeenCalledOnce());
    expect(invoke).not.toHaveBeenCalled();
    finish(); await expect(work).rejects.toBe(failure);
    expect(invoke).toHaveBeenCalledWith("agent_prepare_context_submission",{request},{previewOwnerIntent:{conversationId,fixtureId}});
  } finally {selectAppRuntime(previous);storage.clear();}
});

it("checks a legacy request without owner proof as a read only operation and never replays it", async () => {
  const previous=getAppRuntime(),storage=createTestNamespacedStorage(createBackingStorage(),`owner-status-${crypto.randomUUID()}:`);
  const request={conversationId, requestId, text:"test", resources:[]};
  registerStoragePersistence(storage,{backend:"IndexedDB",pending:false,error:undefined,resetting:false,flush:async()=>{},retry:async()=>{},reset:async()=>{},subscribe:()=>()=>{},close:()=>{}});
  const lookup=vi.fn();
  const preview={bootstrap:{generation:"g",supported:[NATIVE_PREVIEW_OWNER_CAPABILITY]},invoke:lookup} as unknown as NativeAgentPreview;
  const invoke=vi.fn(async(command:string)=>{if(command!=="agent_read_context_submission_prepare_status")throw new Error("unexpected mutation");
    return {schemaVersion:1,intent:request,status:{type:"notFound"}};});
  selectAppRuntime({mode:"preview",storage,gateways:{},nativeAgentPreview:preview,invoke,dispose(){}});
  try {
    const result=await invokeAgentCommand("agent_read_context_submission_prepare_status", {request});
    expect(result).toEqual({schemaVersion:1,intent:request,status:{type:"notFound"}});
    expect(invoke).toHaveBeenCalledExactlyOnceWith("agent_read_context_submission_prepare_status",{request});
    expect(lookup).not.toHaveBeenCalled(); expect(storage.length).toBe(0);
  } finally {selectAppRuntime(previous);storage.clear();}
});
