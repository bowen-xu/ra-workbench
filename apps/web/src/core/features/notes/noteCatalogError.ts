import {NotesGatewayError} from "@research-assistant/data/notes";

export function catalogErrorMessage(reason: unknown): string {
  if (reason instanceof NotesGatewayError) {
    return `${reason.code}: ${reason.message}${reason.currentRevision === undefined ? "" : `（当前代次 ${reason.currentRevision}）`}`;
  }
  if (reason instanceof Error) return reason.message;
  if (typeof reason === "object" && reason !== null) {
    const value = reason as {readonly code?: unknown; readonly message?: unknown; readonly currentRevision?: unknown};
    if (typeof value.message === "string" && value.message.length > 0) {
      const revision = typeof value.currentRevision === "number" ? `（当前代次 ${value.currentRevision}）` : "";
      return typeof value.code === "string" && value.code.length > 0 ? `${value.code}: ${value.message}${revision}` : `${value.message}${revision}`;
    }
    if (typeof value.code === "string" && value.code.length > 0) return value.code;
  }
  return String(reason);
}
