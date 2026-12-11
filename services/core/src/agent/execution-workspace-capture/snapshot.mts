// Original bounded registered-file capture: no-follow, hardlink/size checks, editor CAS and source-version evidence.
import { validateRelativePath } from '../../scoped-text-files/path.mts';
import { validateManifest, validatePath, MAX_FILES, MAX_FILE_BYTES, MAX_WORKSPACE_BYTES, type BaselineFile, type WorkspaceIdentity, type WorkspaceManifest } from '@research-assistant/agent-core/workspace';
import { Directory, readBoundedFile } from '../instructions/directory.mts';
import { normalComponents } from '../instructions.mts';
import { isWorkspaceContextError } from '../workspace-context.mts';
import { scopedSourceDirectory, sha256 } from '../../scoped-text-files/legacy.mts';
import { ExecutionWorkspaceSnapshot, type ExecutionWorkspaceRequest, type EditorBuffer } from '../execution-workspace-capture.mts';

export function validateScope(scope: WorkspaceIdentity) {
  try {
    validateManifest({
      schema_version: 1,
      identity: scope,
      files: [],
    });
  } catch {
    throw 'invalidInput';
  }
}

export interface RegisteredWorkspaceFile {
  readonly relativePath: string;
  readonly sizeBytes: bigint;
  readonly sha256: string;
}

export async function fromFiles(workspaceRoot: string, scope: WorkspaceIdentity, request: ExecutionWorkspaceRequest, files: readonly RegisteredWorkspaceFile[]) {
  const id = request.resourceId;
  if (files.length > MAX_FILES || request.buffers.length > MAX_FILES)
    throw 'budget';
  const buffers = new Map<string, EditorBuffer>();
  let total = 0n;
  for (const buffer of request.buffers) {
    try {
      validateRelativePath(buffer.path);
    } catch {
      throw 'invalidInput';
    }
    if (buffer.editor.session_id === '00000000-0000-0000-0000-000000000000' || buffer.editor.revision === '00000000-0000-0000-0000-000000000000' || buffers.has(buffer.path)) {
      throw 'invalidInput';
    }
    total += BigInt(Buffer.byteLength(buffer.text));
    if (total > ((1n << 64n) - 1n) || BigInt(Buffer.byteLength(buffer.text)) > MAX_FILE_BYTES || total > MAX_WORKSPACE_BYTES) {
      throw 'budget';
    }
    buffers.set(buffer.path, buffer);
  }
  let source: string;
  try {
    source = scopedSourceDirectory(workspaceRoot, id);
  } catch {
    throw 'unavailable';
  }
  let directory: Directory;
  try {
    directory = await Directory.root(source);
  } catch {
    throw 'unavailable';
  }
  try {
    const captured: BaselineFile[] = [];
    const manifest: WorkspaceManifest = {
      schema_version: 1,
      identity: scope,
      files: captured,
    };
    const inputs: {
      path: string;
      bytes: Uint8Array;
    }[] = [];
    total = 0n;
    for (const file of files) {
      try {
        validatePath(file.relativePath);
      } catch {
        throw 'invalidInput';
      }
      if (file.sizeBytes < 0n)
        throw 'conflict';
      const buffer = buffers.get(file.relativePath);
      const bufferBytes = BigInt(Buffer.byteLength(buffer?.text ?? ''));
      const expectedBytes = file.sizeBytes > bufferBytes ? file.sizeBytes : bufferBytes;
      if (total + expectedBytes > ((1n << 64n) - 1n) || total + expectedBytes > MAX_WORKSPACE_BYTES) {
        throw 'budget';
      }
      const [disk, executable] = await readRegistered(directory, file.relativePath, file.sizeBytes);
      const diskHash = sha256(disk);
      if (diskHash.toLowerCase() !== file.sha256.replace(/[A-Z]/gu, (char: string) => char.toLowerCase())) {
        throw 'conflict';
      }
      let bytes: Uint8Array = disk;
      let editor = null;
      if (buffer) {
        buffers.delete(file.relativePath);
        try {
          new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(disk);
        } catch {
          throw 'invalidInput';
        }
        if (diskHash.toLowerCase() !== buffer.expectedDiskSha256.replace(/[A-Z]/gu, (char: string) => char.toLowerCase())) {
          throw 'conflict';
        }
        bytes = Buffer.from(buffer.text);
        editor = buffer.editor;
      }
      total += BigInt(bytes.length);
      if (total > ((1n << 64n) - 1n) || total > MAX_WORKSPACE_BYTES)
        throw 'budget';
      const version = {
        sha256: sha256(bytes),
        byte_size: BigInt(bytes.length),
        executable,
      };
      captured.push({
        file: { path: file.relativePath, version },
        source: {
          resource_id: `${id}/${file.relativePath}`,
          revision: `sha256:${diskHash}`,
          editor,
        },
      });
      inputs.push({ path: file.relativePath, bytes });
    }
    if (buffers.size)
      throw 'conflict';
    captured.sort((a, b) => Buffer.compare(Buffer.from(a.file.path), Buffer.from(b.file.path)));
    try {
      validateManifest(manifest);
    } catch {
      throw 'invalidInput';
    }
    return new ExecutionWorkspaceSnapshot(manifest, inputs);
  } finally {
    await directory.close();
  }
}

export async function readRegistered(root: Directory, path: string, expectedSize: bigint): Promise<readonly [Buffer, boolean]> {
  if (expectedSize > MAX_FILE_BYTES)
    throw 'budget';
  try {
    validateRelativePath(path);
  } catch {
    throw 'invalidInput';
  }
  const parts = normalComponents(path);
  let current: Directory;
  try {
    current = await root.child('.');
  } catch {
    throw 'unavailable';
  }
  try {
    for (let index = 0; index < parts.length; index++) {
      const name = parts[index]!;
      if (index < parts.length - 1) {
        let child;
        try {
          child = await current.child(name);
        } catch {
          throw 'unavailable';
        }
        await current.close();
        current = child;
      } else {
        let file;
        try {
          file = await current.configFile(name);
        } catch {
          throw 'unavailable';
        }
        if (!file)
          throw 'unavailable';
        try {
          const metadata = await file.stat({ bigint: true });
          if (metadata.nlink !== 1n || metadata.size !== expectedSize)
            throw 'conflict';
          const bytes = await readBoundedFile(file, Number(expectedSize + 1n));
          if (BigInt(bytes.length) !== expectedSize)
            throw 'conflict';
          return [bytes, (metadata.mode & 73n) !== 0n];
        } catch (cause) {
          if (isWorkspaceContextError(cause))
            throw cause;
          throw 'unavailable';
        } finally {
          await file.close();
        }
      }
    }
    throw 'invalidInput';
  } finally {
    await current.close();
  }
}
