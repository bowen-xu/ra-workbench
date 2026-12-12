// Original no-follow absence observation: an unregistered file/link/directory still conflicts.
import koffi from 'koffi';
import { validateRelativePath } from '../../scoped-text-files/path.mts';
import { Directory } from '../instructions/directory.mts';
import { normalComponents } from '../instructions.mts';
import { isWorkspaceContextError } from '../workspace-context.mts';
import { scopedSourceDirectory } from '../../scoped-text-files/legacy.mts';

export async function checkAbsent(root: string, workspaceResource: string, path: string) {
  let source: string;
  let parts: string[];
  try {
    validateRelativePath(path);
    parts = normalComponents(path);
  } catch {
    throw 'invalidInput';
  }
  try {
    source = scopedSourceDirectory(root, workspaceResource);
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
    let device: bigint;
    try {
      [device] = await directory.identity();
    } catch {
      throw 'unavailable';
    }
    for (let index = 0; index < parts.length; index++) {
      const name = parts[index]!;
      if (index === parts.length - 1) {
        try {
          if (await directory.presentNoFollow(name))
            throw 'conflict';
          return;
        } catch (cause) {
          if (isWorkspaceContextError(cause))
            throw cause;
          throw 'unavailable';
        }
      }
      let child;
      try {
        child = await directory.optionalChild(name);
      } catch {
        throw 'conflict';
      }
      if (child === null)
        return;
      try {
        if ((await child.identity())[0] !== device)
          throw 'conflict';
      } catch (cause) {
        await child.close();
        if (isWorkspaceContextError(cause))
          throw cause;
        throw 'unavailable';
      }
      await directory.close();
      directory = child;
    }
    throw 'invalidInput';
  } finally {
    await directory.close();
  }
}
