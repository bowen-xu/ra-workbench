// Node equivalent of the original NotesError/StorageError -> NotesCommandError boundary.
import {StorageError} from '../storage/error.mts';
import {NotesError, NotesCommandError} from './error.mts';
export async function command<T>(operation: () => Promise<T>): Promise<T> {
  try {return await operation();}
  catch (cause) {
    if (cause instanceof NotesCommandError) throw cause;
    if (cause instanceof NotesError || cause instanceof StorageError) throw NotesCommandError.from(cause);
    throw NotesCommandError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));
  }
}
