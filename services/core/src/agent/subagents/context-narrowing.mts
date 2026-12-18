import { randomUUID } from 'node:crypto';
import { checkModelSignal, type ToolCall } from '@research-assistant/agent-core/model';
import { isJsonObject, rustTrim } from '@research-assistant/agent-core/primitives';
import type { ContextText, SubmissionRecord } from '@research-assistant/agent-core/submission';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../../storage/index.mts';
import type { AgentSessionService } from '../service.mts';
import { nativeScopeForContext } from '../workspace-resources.mts';
import { isAttachmentResource } from '../context-session/sources.mts';
import { ResourceTools, type Entry } from '../context-session/resource-tools.mts';
import * as fileHandle from '../context-session/resource-tools/file-handle.mts';
import * as sourceLink from '../context-session/resource-tools/source-link.mts';
import {
  MAX_FORK_CONTEXT_CHARS,
  type SubagentFocus,
  type SubagentRole,
} from './types.mts';

export class SubagentScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SubagentScopeError';
  }
}

export interface NarrowedSubagentScope {
  readonly context: ContextText[];
  readonly focusLabel: string | null;
  readonly augmentedPrompt: string;
}

const encodeAnchor = (value: JsonValue): string =>
  Buffer.from(encodeCanonicalJsonValue(value)).toString('utf8');

export function downgradeContextToReadOnly(items: readonly ContextText[]): ContextText[] {
  return items.map(item => {
    if (item.anchor === null) {
      return structuredClone(item);
    }
    try {
      const parsed = decodeJsonValue(Buffer.from(item.anchor));
      if (!isJsonObject(parsed)) {
        return structuredClone(item);
      }
      const nextAnchor: Record<string, JsonValue> = {
        ...parsed,
        contextAccess: 'readOnly',
      };
      if (isJsonObject(nextAnchor.resource)) {
        const resCopy: Record<string, JsonValue> = { ...nextAnchor.resource };
        if ('access' in resCopy && typeof resCopy.access === 'string') {
          resCopy.access = 'readOnly';
        }
        if ('newMemberAccess' in resCopy && resCopy.newMemberAccess !== null) {
          resCopy.newMemberAccess = 'readOnly';
        }
        nextAnchor.resource = resCopy;
      }
      return {
        ...structuredClone(item),
        anchor: encodeAnchor(nextAnchor),
      };
    } catch {
      return structuredClone(item);
    }
  });
}

function entryDisplayName(entry: Entry): string {
  try {
    const parsed = decodeJsonValue(Buffer.from(entry.identity.text));
    if (isJsonObject(parsed) && typeof parsed.label === 'string' && parsed.label.trim() !== '') {
      return parsed.label.trim();
    }
  } catch { }
  return sourceLink.address(entry) ?? entry.identity.resourceId;
}

function validatePageBounds(startPage: bigint | null, endPage: bigint | null): {
  readonly start1: number;
  readonly end1: number;
  readonly zeroBased: { readonly startPage: number; readonly endPage: number };
} | null {
  if (startPage === null && endPage === null) {
    return null;
  }
  const s = startPage ?? 1n;
  const e = endPage ?? s;
  if (s < 1n || e < s || e > 100_000n) {
    throw new SubagentScopeError('focus.startPage and focus.endPage must be 1-based positive integers with endPage >= startPage.');
  }
  return {
    start1: Number(s),
    end1: Number(e),
    zeroBased: { startPage: Number(s - 1n), endPage: Number(e - 1n) },
  };
}

async function buildForkedParentDigest(
  sessions: AgentSessionService,
  parentConversationId: string,
  currentParentTurnId: string,
): Promise<string | null> {
  try {
    const history = await sessions.open(parentConversationId);
    const blocks: string[] = [];
    for (const turnId of history.turnOrder()) {
      if (turnId === currentParentTurnId) {
        break;
      }
      const turn = history.turn(turnId);
      if (!turn || turn.taskKind !== 'regular') {
        continue;
      }
      for (const itemId of turn.itemOrder) {
        const item = turn.items.get(itemId);
        if (!item || !item.completed || item.text.trim() === '') {
          continue;
        }
        if (item.kind.type === 'userMessage') {
          blocks.push(`[User]\n${item.text.trim()}`);
        } else if (item.kind.type === 'assistantMessage') {
          blocks.push(`[Assistant]\n${item.text.trim()}`);
        }
      }
    }
    if (blocks.length === 0) {
      return null;
    }
    const joined = blocks.join('\n\n');
    const chars = [...joined];
    if (chars.length <= MAX_FORK_CONTEXT_CHARS) {
      return joined;
    }
    return '...(earlier turns omitted)...\n\n' + chars.slice(chars.length - MAX_FORK_CONTEXT_CHARS).join('');
  } catch {
    return null;
  }
}

/** Narrows subagent resource grants and emits compact location metadata without pre-copying source text. */
export async function buildNarrowedSubagentScope(params: {
  readonly store: AppStore;
  readonly sessions: AgentSessionService;
  readonly parentRecord: SubmissionRecord;
  readonly agentType: SubagentRole;
  readonly message: string;
  readonly forkContext: boolean;
  readonly focus: SubagentFocus | null;
  readonly signal?: AbortSignal;
}): Promise<NarrowedSubagentScope> {
  const { store, sessions, parentRecord, agentType, message, forkContext, focus, signal } = params;
  checkModelSignal(signal);

  const promptSections: string[] = [];

  if (forkContext) {
    const parentDigest = await buildForkedParentDigest(
      sessions,
      parentRecord.conversation_id,
      parentRecord.turn_id,
    );
    if (parentDigest !== null) {
      promptSections.push(
        `<parent_conversation_context>\n${parentDigest}\n</parent_conversation_context>`,
      );
    }
  }

  let selectedContext: ContextText[] = [...structuredClone(parentRecord.input.context)];
  let focusLabel: string | null = null;
  let locationDescriptor: string | null = null;

  if (focus !== null) {
    const fileIdArg = focus.fileId !== null && rustTrim(focus.fileId) !== '' ? rustTrim(focus.fileId) : null;
    const sourceIdArg = focus.sourceId !== null && rustTrim(focus.sourceId) !== '' ? rustTrim(focus.sourceId) : null;
    const pathArg = focus.path !== null && rustTrim(focus.path) !== '' ? rustTrim(focus.path) : null;
    const selectorCount = Number(fileIdArg !== null) + Number(sourceIdArg !== null) + Number(pathArg !== null);
    if (selectorCount > 1) {
      throw new SubagentScopeError('focus accepts at most one resource selector among fileId, sourceId, or path.');
    }
    const pageBounds = validatePageBounds(focus.startPage, focus.endPage);

    if (selectorCount === 1 || pageBounds !== null) {
      const resourceTools = new ResourceTools(store, parentRecord, await nativeScopeForContext(store, parentRecord));
      const syntheticListCall: ToolCall = {
        callId: randomUUID(),
        namespace: null,
        name: 'research_list_sources',
        arguments: {},
        rawArgumentsJson: '{}',
      };
      const labels = await resourceTools.labelsFor(syntheticListCall, signal);
      const inventories = await resourceTools.inventoriesFor(signal);
      const ownership = await resourceTools.ownershipFor(signal);

      let allEntries: Entry[] = [];
      let matched: Entry | undefined;
      {
        const guard = await store.connection();
        try {
          allEntries = await resourceTools.entries(guard.raw, labels, inventories, ownership);
          if (fileIdArg !== null) {
            matched = allEntries.find(entry => fileHandle.id(entry) === fileIdArg);
          } else if (sourceIdArg !== null) {
            matched = allEntries.find(entry => entry.identity.sourceId === sourceIdArg);
          } else if (pathArg !== null) {
            matched = allEntries.find(entry => sourceLink.address(entry) === pathArg);
          } else if (pageBounds !== null) {
            const pdfEntries = allEntries.filter(
              entry => entry.resource !== null && isAttachmentResource(entry.resource),
            );
            if (pdfEntries.length === 1) {
              matched = pdfEntries[0];
            } else {
              throw new SubagentScopeError(
                'Multiple attachment sources are authorized; specify focus.fileId or focus.sourceId alongside startPage/endPage.',
              );
            }
          }
        } finally {
          await guard.close();
        }
      }

      if (matched === undefined) {
        throw new SubagentScopeError(
          'Requested focus resource is not present in the parent turn authorized context.',
        );
      }

      if (
        pageBounds !== null &&
        matched.resource !== null &&
        isAttachmentResource(matched.resource) &&
        matched.resource.pageIndex !== null
      ) {
        const allowed1Based = matched.resource.pageIndex + 1;
        if (pageBounds.start1 !== allowed1Based || pageBounds.end1 !== allowed1Based) {
          throw new SubagentScopeError(
            `Parent context only authorizes single page ${allowed1Based}; subagent cannot expand page scope.`,
          );
        }
      }

      const matchedSourceId = matched.identity.sourceId;
      const directMatches = parentRecord.input.context.filter(item => item.sourceId === matchedSourceId);
      const focusedItems = directMatches.length > 0 ? structuredClone(directMatches) : [structuredClone(matched.identity)];
      if (agentType === 'explorer') {
        selectedContext = focusedItems;
      } else {
        const focusSourceIds = new Set(focusedItems.map(item => item.sourceId));
        const retainedNonAttachmentIds = new Set(
          allEntries
            .filter(entry => entry.resource !== null && !isAttachmentResource(entry.resource))
            .map(entry => entry.identity.sourceId),
        );
        const siblingGrants = parentRecord.input.context
          .filter(item => !focusSourceIds.has(item.sourceId) && retainedNonAttachmentIds.has(item.sourceId))
          .map(item => structuredClone(item));
        selectedContext = [...focusedItems, ...siblingGrants];
      }

      const display = entryDisplayName(matched);
      const canonicalUrl = sourceLink.address(matched);
      const matchedFileId = fileHandle.id(matched);
      focusLabel =
        pageBounds !== null
          ? `${display} (p. ${pageBounds.start1}–${pageBounds.end1})`
          : display;

      const locationParts: string[] = [
        `title="${display.replaceAll('"', "'")}"`,
        ...(canonicalUrl !== null ? [`sourceUrl="${canonicalUrl}"`] : []),
        ...(matchedFileId !== null ? [`fileId="${matchedFileId}"`] : [`sourceId="${matchedSourceId}"`]),
        ...(pageBounds !== null ? [`startPage=${pageBounds.start1}`, `endPage=${pageBounds.end1}`] : []),
      ];
      locationDescriptor =
        `[Assigned Source Location: ${locationParts.join(' | ')} — do NOT assume source text is in your prompt; call research_read_source yourself with this handle${pageBounds !== null ? ` and startPage=${pageBounds.start1}, endPage=${pageBounds.end1}` : ''} (following nextChar until null) to read the entire assigned scope.]`;
    }
  }

  if (agentType === 'explorer') {
    selectedContext = downgradeContextToReadOnly(selectedContext);
  }

  if (locationDescriptor !== null) {
    promptSections.push(locationDescriptor);
  }
  promptSections.push(message.trim());

  return {
    context: selectedContext,
    focusLabel,
    augmentedPrompt: promptSections.join('\n\n'),
  };
}
