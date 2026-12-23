import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {MARKDOWN_REFRESH_MS, MarkdownRenderQueue, type MarkdownWorkerPort} from "./MarkdownRenderQueue";
import type {MarkdownReply, MarkdownRequest} from "./markdownProtocol";
let port: MarkdownWorkerPort, queue: MarkdownRenderQueue, sent: MarkdownRequest[];
const input = (value: string, streaming = true) => ({value, streaming, reveal: true});
function reply(index: number, tree = true): void {
  const request = sent[index]!;
  if (request.kind !== "render") throw new Error("expected render");
  port.onmessage?.({data: {kind: "rendered", owner: request.owner, revision: request.revision,
    blocks: [{revision: index + 1, ...(tree ? {tree: {type: "text", value: request.input.value}} : {})}]} as MarkdownReply} as MessageEvent<MarkdownReply>);
}
beforeEach(() => {
  vi.useFakeTimers(); sent = [];
  port = {onmessage: null, onerror: null, onmessageerror: null, postMessage: request => sent.push(request), terminate: vi.fn()};
  queue = new MarkdownRenderQueue(() => port);
});
afterEach(() => {vi.useRealTimers();});
it("coalesces a burst into one latest pending snapshot without losing the final source", () => {
  const receive = vi.fn(), client = queue.connect(receive);
  client.update(input("a"));
  for (let i = 0; i < 1000; i++) client.update(input(`a${i}`));
  expect(sent).toHaveLength(1);
  reply(0); expect(receive).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(MARKDOWN_REFRESH_MS - 1); expect(sent).toHaveLength(1);
  vi.advanceTimersByTime(1); expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({input: {value: "a999"}});
  client.update(input("a999 final", false));
  reply(1); expect(receive).toHaveBeenCalledOnce();
  expect(sent).toHaveLength(3); // final does not wait another refresh interval
  reply(2); expect(receive.mock.lastCall?.[0].value).toBe("a999 final");
  client.dispose(); expect(port.terminate).toHaveBeenCalledOnce();
});
it("ignores replaced content and obsolete or foreign worker replies", () => {
  const receive = vi.fn(), client = queue.connect(receive);
  client.update(input("old")); client.update(input("replacement", false));
  port.onmessage?.({data: {kind: "failed", owner: 9, revision: 99, code: "AGENT_MARKDOWN_RENDER_FAILED"}} as MessageEvent<MarkdownReply>);
  expect(receive).not.toHaveBeenCalled();
  reply(0); expect(receive).not.toHaveBeenCalled();
  reply(1); expect(receive.mock.lastCall?.[0].value).toBe("replacement");
  client.dispose();
});
it("services multiple owners fairly, releases caches and cancels queued work on unmount", () => {
  const first = vi.fn(), second = vi.fn();
  const a = queue.connect(first), b = queue.connect(second);
  a.update(input("a")); b.update(input("b")); a.update(input("a tail"));
  reply(0); vi.advanceTimersByTime(MARKDOWN_REFRESH_MS);
  expect(sent[1]).toMatchObject({input: {value: "b"}});
  b.dispose(); reply(1); expect(second).not.toHaveBeenCalled();
  a.dispose(); vi.runAllTimers();
  expect(sent.filter(request => request.kind === "render")).toHaveLength(2);
  expect(port.terminate).toHaveBeenCalledOnce();
});
it("retains exact plain text on worker failure instead of parsing synchronously", () => {
  const receive = vi.fn(), client = queue.connect(receive);
  client.update(input("unparsed **text**")); port.onerror?.(new Event("error"));
  expect(receive.mock.lastCall?.[0]).toMatchObject({value: "unparsed **text**", failed: true});
  client.update(input("new content"));
  expect(receive.mock.lastCall?.[0].value).toBe("new content");
  expect(port.terminate).toHaveBeenCalledOnce(); client.dispose();
});
it("preserves block identity across an unchanged worker patch", () => {
  const receive = vi.fn(), client = queue.connect(receive);
  client.update(input("first")); reply(0);
  const block = receive.mock.lastCall![0].blocks[0];
  client.update(input("first next", false));
  const request = sent[1]!;
  if (request.kind !== "render") throw new Error("expected render");
  port.onmessage?.({data: {kind: "rendered", owner: request.owner, revision: request.revision,
    blocks: [{revision: block.revision}]} as MarkdownReply} as MessageEvent<MarkdownReply>);
  expect(receive.mock.lastCall![0].blocks[0]).toBe(block);
  client.dispose();
});
it("fails safely rather than throwing when a block reuse reference has no matching cache", () => {
  const receive = vi.fn(), client = queue.connect(receive);
  client.update(input("exact text"));
  expect(() => reply(0, false)).not.toThrow();
  expect(receive.mock.lastCall?.[0]).toMatchObject({failed: true, value: "exact text"});
  expect(port.terminate).toHaveBeenCalledOnce(); client.dispose();
});
it("retains recently rendered snapshots across single-client unmount/remount and clears on failure", () => {
  const receive = vi.fn(), client = queue.connect(receive);
  client.update(input("已排版正文", true));
  reply(0);
  const blocks = receive.mock.lastCall![0].blocks;
  client.dispose();
  expect(port.terminate).toHaveBeenCalledOnce();
  // Exact reveal hit and non-reveal fallback both prevent blank flash on remount.
  expect(queue.peek("已排版正文", true, true)).toMatchObject({value: "已排版正文", streaming: true, reveal: true, blocks, failed: false});
  expect(queue.peek("已排版正文", false, false)).toMatchObject({value: "已排版正文", streaming: false, reveal: true, blocks, failed: false});
  const next = queue.connect(vi.fn());
  next.update(input("已排版正文", false));
  port.onerror?.(new Event("error"));
  expect(queue.peek("已排版正文", false, false)).toBeNull();
  next.dispose();
});

it("keeps the shared worker alive and retains LRU cache across conversation switches when keepWorkerAlive is enabled", () => {
  let created = 0;
  const sharedSent: MarkdownRequest[] = [];
  const sharedPort: MarkdownWorkerPort = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage: request => sharedSent.push(request),
    terminate: vi.fn(),
  };
  const sharedQueue = new MarkdownRenderQueue(() => {
    created++;
    return sharedPort;
  }, { keepWorkerAlive: true });

  const replyShared = (index: number) => {
    const request = sharedSent[index]!;
    if (request.kind !== "render") throw new Error("expected render");
    sharedPort.onmessage?.({
      data: {
        kind: "rendered",
        owner: request.owner,
        revision: request.revision,
        blocks: [{ revision: index + 1, tree: { type: "text", value: request.input.value } }],
      } as MarkdownReply,
    } as MessageEvent<MarkdownReply>);
  };

  // Conversation A mounts and renders a message
  const receiveA = vi.fn();
  const clientA = sharedQueue.connect(receiveA);
  clientA.update(input("会话 A 正文", false));
  replyShared(0);
  const blocksA = receiveA.mock.lastCall![0].blocks;

  // Switch A -> B: all clients from A dispose (clients.size hits 0), worker must NOT terminate!
  clientA.dispose();
  expect(created).toBe(1);
  expect(sharedPort.terminate).not.toHaveBeenCalled();

  // Conversation B mounts and renders using the same worker
  const receiveB = vi.fn();
  const clientB = sharedQueue.connect(receiveB);
  clientB.update(input("会话 B 正文", false));
  const bRenderIdx = sharedSent.findIndex(req => req.kind === "render" && req.input.value === "会话 B 正文");
  replyShared(bRenderIdx);
  clientB.dispose();
  expect(created).toBe(1);
  expect(sharedPort.terminate).not.toHaveBeenCalled();

  // Switch back B -> A: peek hits cached AST immediately without recreating worker
  expect(sharedQueue.peek("会话 A 正文", false, false)).toMatchObject({
    value: "会话 A 正文",
    blocks: blocksA,
    failed: false,
  });

  // Only explicit scope destroy() terminates the shared worker
  sharedQueue.destroy();
  expect(sharedPort.terminate).toHaveBeenCalledOnce();
});
