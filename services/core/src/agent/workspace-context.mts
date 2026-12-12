import { encodeJsonValue } from "@research-assistant/workbench-backend-sdk/json-wire";
import type { ContextText } from "@research-assistant/agent-core/submission";
import type { Connection } from "../storage/connection.mts";
import type { WorkspaceScope } from "./workspace-resources.mts";
/** Migrated workspace context contracts from legacy native SDK snapshot. */
import type { JsonValue } from "@research-assistant/workbench-backend-sdk/json-wire";
import type { SerdeResult, Serde, Shape } from "@research-assistant/workbench-backend-sdk/serde";
import { defineSerde } from "@research-assistant/workbench-backend-sdk/serde";

export interface WorkspaceContextRequest {
  readonly "resourceId": string;
  readonly "files": readonly (WorkspaceContextFile)[];
}
export const WorkspaceContextRequestSerde: Serde<WorkspaceContextRequest> = defineSerde<WorkspaceContextRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "resourceId": { shape: { kind: 'uuid' } },
    "files": { shape: {
        kind: 'array',
        item: { kind: 'ref', resolve: () => WorkspaceContextFileSerde.shape },
      } },
  },
});

export interface WorkspaceContextFile {
  readonly "relativePath": string;
  readonly "expectedDiskSha256": string;
  readonly "buffer": (WorkspaceContextBuffer | null);
  readonly "selection": (WorkspaceContextSelection | null);
}
export const WorkspaceContextFileSerde: Serde<WorkspaceContextFile> = defineSerde<WorkspaceContextFile>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "relativePath": { shape: { kind: 'string' } },
    "expectedDiskSha256": { shape: { kind: 'string' } },
    "buffer": { shape: {
        kind: 'option',
        item: { kind: 'ref', resolve: () => WorkspaceContextBufferSerde.shape },
      } },
    "selection": { shape: {
        kind: 'option',
        item: { kind: 'ref', resolve: () => WorkspaceContextSelectionSerde.shape },
      } },
  },
});

export interface WorkspaceContextBuffer {
  readonly "revision": string;
  readonly "text": string;
}
export const WorkspaceContextBufferSerde: Serde<WorkspaceContextBuffer> = defineSerde<WorkspaceContextBuffer>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "revision": { shape: { kind: 'uuid' } },
    "text": { shape: { kind: 'string' } }
  },
});

export interface WorkspaceContextSelection {
  readonly "startUtf16": bigint;
  readonly "endUtf16": bigint;
}
export const WorkspaceContextSelectionSerde: Serde<WorkspaceContextSelection> = defineSerde<WorkspaceContextSelection>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "startUtf16": { shape: { kind: 'usize' } },
    "endUtf16": { shape: { kind: 'usize' } },
  },
});
export type WorkspaceContextError = "invalidInput" | "conflict" | "unavailable" | "budget";
export const WorkspaceContextErrorSerde: Serde<WorkspaceContextError> = defineSerde<WorkspaceContextError>({
  kind: 'enum',
  variants: [
    {
      name: "invalidInput",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "conflict",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "unavailable",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "budget",
      shape: { kind: 'unit' },
      unit: true,
    },
  ],
});

export function workspaceContextErrorMessage(value: WorkspaceContextError): string {
  if (value === "invalidInput")
    return "invalid workspace context selection";
  if (value === "conflict")
    return "workspace context changed; refresh its snapshot";
  if (value === "unavailable")
    return "workspace context source unavailable";
  if (value === "budget")
    return "workspace context exceeds its budget";
  throw new Error('invalid WorkspaceContextError');
}
export type SelectedWorkspaceContext = (db: Connection, root: string, request: WorkspaceContextRequest) => Promise<readonly ContextText[]>;
export type CurrentWorkspaceFile = (db: Connection, root: string, workspaceResource: string, path: string) => Promise<readonly ContextText[]>;

export interface WorkspaceContextSource {
  selected: SelectedWorkspaceContext;
  currentFile: CurrentWorkspaceFile;
}
export type ContextNeed = unknown;
/** Suspensions throw the unique Flow<WorkspaceContextError,ContextNeed>; owners settle SQL before awaiting. */
export type ContextRead<T> = Promise<T>;
export abstract class WorkspaceContextReader {
  resourceScope(): WorkspaceScope | null {
    return null;
  }
  abstract selected(db: Connection, root: string, request: WorkspaceContextRequest): ContextRead<readonly ContextText[]>;
  abstract currentFile(db: Connection, root: string, workspaceResource: string, path: string): ContextRead<readonly ContextText[]>;
}
/** Node thrown-value boundary for the original SDK-owned finite enum. */
export function isWorkspaceContextError(value: unknown): value is WorkspaceContextError {
  if (typeof value !== 'string')
    return false;
  try {
    return WorkspaceContextErrorSerde.decode(encodeJsonValue(value)) === value;
  } catch {
    return false;
  }
}
