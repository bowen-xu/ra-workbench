/** Original paper_reading.rs::fresh_bootstrap and inline SSE fixture helper. */
import type {PaperAiReadingPrepareResult, PaperAiReadingContextItem, PaperAiReadingTurn, PaperReadingSessionBootstrap} from '../../../../src/ai/paper-reading-contracts.mts';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {AiError} from '../../../../src/ai/error.mts';

export function freshBootstrap(): PaperReadingSessionBootstrap {return {kind: 'fresh_paper', sourceWorkflowId: null, sourceWorkflowRevision: null, messages: [], hash: 'a'.repeat(64)};}
export function emptyPrepared(): PaperAiReadingPrepareResult {return {session: null, attachmentStatuses: [], contextItems: [], imageRequests: [], textItemCount: 0n, tableItemCount: 0n, pictureItemCount: 0n, model: null};}
export function textItem(text = '全文段落'): PaperAiReadingContextItem {return {id: 'P1-T1', paperId: 'paper', attachmentId: 'att', contentSha256: 'a'.repeat(64), parseRunId: 'run', rawRef: '#/texts/0', kind: 'text', label: null, pageIndex: 0, regions: [], charspan: [0n, 4n], sourceTextHash: 'text-hash', text, tableJson: null};}
export function priorTurn(): PaperAiReadingTurn {return {id: 'turn-1', sessionId: 'session', ordinal: 0n, userMessage: '第一问', assistantMessage: '第一答 [P1-T1]',
  messages: [{id: 'turn-1-user', role: 'user', content: '第一问'}, {id: 'turn-1-assistant', role: 'assistant', content: '第一答 [P1-T1]'}, {id: 'turn-1-steer', role: 'user', content: '同轮追问'}, {id: 'turn-1-assistant-2', role: 'assistant', content: '同轮续答'}],
  providerId: 'qwen', modelId: 'qwen-vl', reasoningEffort: null, contextWindowTokens: null, contextWindowSource: null, status: 'succeeded', inputHash: null, outputHash: null,
  inputTokens: null, outputTokens: null, errorCode: null, errorMessage: null, conceptRetrievalEnabled: false, conceptRetrievalTraceId: null, createdAt: 'now', finishedAt: 'later'};}
export function takeCompleteSseLines(buffer: number[]): string[] {
  const lines: string[] = [];
  for (;;) {
    const newline = buffer.indexOf(10); if (newline < 0) return lines;
    const bytes = buffer.splice(0, newline + 1); bytes.pop(); if (bytes.at(-1) === 13) bytes.pop();
    let line: string; try {line = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(Uint8Array.from(bytes));} catch {throw new AiError('Provider', 'invalid_response');}
    lines.push(rustTrim(line));
  }
}
