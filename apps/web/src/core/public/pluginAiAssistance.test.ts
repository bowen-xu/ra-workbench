import {beforeEach, expect, it, vi} from "vitest";
import type {AiAssistanceGateway} from "./aiAssistance";
import {getAiAssistanceGateway} from "./pluginAiAssistance";

const state = vi.hoisted(() => ({gateway: undefined as AiAssistanceGateway | undefined}));
vi.mock("./aiAssistance", () => ({getAiAssistanceGateway: () => state.gateway}));
beforeEach(() => {state.gateway = undefined;});

it("reads projected gateway methods lazily and retains the selected gateway projection", async () => {
  const result = {taskKind: "synthetic-task", scopeObjectId: "scope-1"};
  const first = vi.fn(async () => result), next = vi.fn(async () => result), cancel = vi.fn(async () => false);
  let selected = first;
  const reads = {preview: 0, cancel: 0};
  state.gateway = {
    get previewTask() {reads.preview += 1; return selected;},
    get cancelRun() {reads.cancel += 1; return cancel;},
  } as unknown as AiAssistanceGateway;
  const gateway = getAiAssistanceGateway();
  expect(getAiAssistanceGateway()).toBe(gateway);
  expect(reads).toEqual({preview: 0, cancel: 0});
  const captured = gateway.previewTask;
  expect(captured).toBe(first);
  selected = next;
  expect(gateway.previewTask).toBe(next);
  const draft = {taskKind: "synthetic-task", scopeObjectId: "scope-1"} as unknown as Parameters<AiAssistanceGateway["previewTask"]>[0];
  await expect(captured(draft)).resolves.toBe(result);
  await expect(gateway.cancelRun("run-1")).resolves.toBe(false);
  expect(first).toHaveBeenCalledExactlyOnceWith(draft);
  expect(next).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledExactlyOnceWith("run-1");
  expect(gateway).not.toHaveProperty("setCredential");
  expect(gateway).not.toHaveProperty("invoke");
  expect(Object.isFrozen(gateway)).toBe(true);
});

it("preserves the original rejection object and selected-owner function binding", async () => {
  const failure = Object.assign(new Error("synthetic_ai_failure"), {code: "synthetic_failure", requestId: "synthetic-request"});
  const owner = {
    async preview(_draft: unknown) {throw failure;},
    async cancel(_runId: string) {expect(this).toBe(owner); return true;},
  };
  const preview = owner.preview.bind(owner), cancel = owner.cancel.bind(owner);
  state.gateway = {previewTask: preview, cancelRun: cancel} as unknown as AiAssistanceGateway;
  const gateway = getAiAssistanceGateway();
  expect(gateway.previewTask).toBe(preview);
  expect(gateway.cancelRun).toBe(cancel);
  await expect(gateway.previewTask({} as unknown as Parameters<AiAssistanceGateway["previewTask"]>[0])).rejects.toBe(failure);
  await expect(gateway.cancelRun("synthetic-run")).resolves.toBe(true);
});
