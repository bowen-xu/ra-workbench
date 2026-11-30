import {lazy} from "react";

/** Defer the editor graph until a note surface is first needed. */
export const CoreNoteWorkspace = lazy(async () => {
  const module = await import("../features/notes/workspace/CoreNoteWorkspace");
  return {default: module.CoreNoteWorkspace};
});

export const CoreNoteWorkspaceHost = lazy(async () => {
  const module = await import("../features/notes/workspace/CoreNoteWorkspaceHost");
  return {default: module.CoreNoteWorkspaceHost};
});
