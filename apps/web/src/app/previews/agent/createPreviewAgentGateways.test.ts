// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { createPreviewAgentGateways, type PreviewAgentGatewaysHandle } from "./createPreviewAgentGateways";

let handle: PreviewAgentGatewaysHandle | undefined;

afterEach(() => {
  handle?.dispose();
  handle = undefined;
});

describe("createPreviewAgentGateways", () => {
  it("creates, lists, renames, archives, searches, and deletes conversations", async () => {
    handle = createPreviewAgentGateways({ replyDelayMs: 5 });
    const {
      agentSessionGateway,
      agentCatalogGateway,
      agentMetadataGateway,
      agentArchiveGateway,
      agentSearchGateway,
      agentDeletionGateway,
    } = handle.gateways;

    const id = "11111111-1111-4111-8111-111111111111";
    const created = await agentSessionGateway!.create(id);
    expect(created).toMatchObject({ conversationId: id, watermark: 0 });

    const initialMeta = await agentMetadataGateway!.read({ id });
    expect(initialMeta.title).toBe("新对话");

    await agentCatalogGateway!.rename({
      operationId: "22222222-2222-4222-8222-222222222222",
      id,
      expectedTitle: "新对话",
      title: "阅读讨论",
    });

    const page = await agentCatalogGateway!.list({ archived: false, limit: 20, before: null, binding: null });
    expect(page.conversations.map((item) => item.title)).toEqual(["阅读讨论"]);

    const search = await agentSearchGateway!.search({
      term: "讨论",
      scope: { archived: false, limit: 20, before: null, binding: null },
    });
    expect(search.hits).toHaveLength(1);
    expect(search.hits[0]?.conversation.id).toBe(id);

    await agentArchiveGateway!.setArchived({
      operationId: "33333333-3333-4333-8333-333333333333",
      id,
      archived: true,
      expectedWatermark: 0,
    });
    const archivedPage = await agentCatalogGateway!.list({ archived: true, limit: 20, before: null, binding: null });
    expect(archivedPage.conversations.map((item) => item.id)).toEqual([id]);

    await agentDeletionGateway!.delete({
      schemaVersion: 1,
      requestId: "44444444-4444-4444-8444-444444444444",
      conversationId: id,
      binding: null,
      expectedTitle: "阅读讨论",
      expectedDurableCount: 0,
      force: true,
    });
    await expect(agentMetadataGateway!.read({ id })).rejects.toBe("notFound");
  });

  it("prepares and starts a turn with attached context and streams a mock assistant reply", async () => {
    handle = createPreviewAgentGateways({ replyDelayMs: 5 });
    const { agentContextGateway, agentSessionGateway } = handle.gateways;
    const conversationId = "55555555-5555-4555-8555-555555555555";
    const requestId = "66666666-6666-4666-8666-666666666666";

    const preview = await agentContextGateway!.prepare({
      conversationId,
      requestId,
      text: "请总结这份材料的核心方法",
      resources: [{ kind: "note", resourceId: "source-1", path: "example-source.pdf" }],
    });
    expect(preview.conversationId).toBe(conversationId);
    expect(preview.requestId).toBe(requestId);

    const restored = await agentContextGateway!.restore({ conversationId, requestId });
    expect(restored.turnId).toBe(preview.turnId);

    const started = await agentContextGateway!.start(preview);
    expect(started.alreadyStarted).toBe(false);
    expect(started.turnId).toBe(preview.turnId);

    let afterSeq = 0;
    const collectedText: string[] = [];
    let finishedOutcome: string | null = null;
    for (let attempt = 0; attempt < 20 && finishedOutcome === null; attempt += 1) {
      const wait = await agentSessionGateway!.waitForHistory({ conversationId, afterSeq, waitMs: 500 });
      const history = await agentSessionGateway!.readHistory({ conversationId, afterSeq, limit: 100 });
      afterSeq = history.watermark;
      for (const event of history.events) {
        if (event.payload.type === "textDelta") collectedText.push(event.payload.text);
        if (event.payload.type === "turnFinished") finishedOutcome = event.payload.outcome;
      }
      if (wait.watermark === null && finishedOutcome === null) break;
    }

    expect(finishedOutcome).toBe("completed");
    const combined = collectedText.join("");
    expect(combined).toContain("请总结这份材料的核心方法");
    expect(combined).toContain("预览模式模拟回复");
    expect(combined).toContain("example-source.pdf");
  });

  it("supports interrupting an active mock turn and provides a ready preview model configuration", async () => {
    handle = createPreviewAgentGateways({ replyDelayMs: 200 });
    const { agentContextGateway, agentSessionGateway, agentTaskObservationGateway, getAiAssistanceGateway } = handle.gateways;

    const llmConfig = await getAiAssistanceGateway!.getLlmConfiguration();
    expect(llmConfig.providers.some((provider) => provider.enabled && provider.credentialConfigured)).toBe(true);
    expect(llmConfig.defaultModels[0]?.selection).toBeDefined();
    expect(agentContextGateway!.steer).toBeUndefined();

    const conversationId = "77777777-7777-4777-8777-777777777777";
    const requestId = "88888888-8888-4888-8888-888888888888";
    const preview = await agentContextGateway!.prepare({
      conversationId,
      requestId,
      text: "长回答测试",
      resources: [],
    });
    const started = await agentContextGateway!.start(preview);
    expect(started.runId).toBeTruthy();

    const pendingObservation = await agentTaskObservationGateway!.observe({
      conversationId,
      turnId: preview.turnId,
      runId: started.runId!,
    });
    expect(pendingObservation.status).toEqual({ type: "pending" });

    await agentContextGateway!.interrupt(conversationId, preview.turnId);

    const canceledObservation = await agentTaskObservationGateway!.observe({
      conversationId,
      turnId: preview.turnId,
      runId: started.runId!,
    });
    expect(canceledObservation.status).toEqual({ type: "finished", completion: "canceled", diagnostic: null });

    const history = await agentSessionGateway!.readHistory({ conversationId, afterSeq: 0, limit: 100 });
    const finished = history.events.find((event) => event.payload.type === "turnFinished");
    expect(finished?.payload).toMatchObject({ type: "turnFinished", outcome: "canceled" });
  });

  it("reports finished completed task observation after a mock turn completes", async () => {
    handle = createPreviewAgentGateways({ replyDelayMs: 5 });
    const { agentContextGateway, agentSessionGateway, agentTaskObservationGateway } = handle.gateways;
    const conversationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const requestId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const preview = await agentContextGateway!.prepare({
      conversationId,
      requestId,
      text: "核对完成态",
      resources: [],
    });
    const started = await agentContextGateway!.start(preview);
    expect(started.runId).toBeTruthy();

    let afterSeq = 0;
    let finishedOutcome: string | null = null;
    for (let attempt = 0; attempt < 20 && finishedOutcome === null; attempt += 1) {
      await agentSessionGateway!.waitForHistory({ conversationId, afterSeq, waitMs: 500 });
      const history = await agentSessionGateway!.readHistory({ conversationId, afterSeq, limit: 100 });
      afterSeq = history.watermark;
      for (const event of history.events) {
        if (event.payload.type === "turnFinished") finishedOutcome = event.payload.outcome;
      }
    }
    expect(finishedOutcome).toBe("completed");

    const observation = await agentTaskObservationGateway!.observe({
      conversationId,
      turnId: preview.turnId,
      runId: started.runId!,
    });
    expect(observation.status).toEqual({ type: "finished", completion: "completed", diagnostic: null });
  });
});
