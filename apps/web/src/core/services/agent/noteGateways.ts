import {
  createAgentNoteApplicationGateway,
  createAgentNoteContextGateway,
  createAgentNoteQueueGateway,
  createAgentNoteRecoveryGateway,
  createAgentNoteRejectionGateway,
  createAgentNoteReviewGateway,
  createAgentNoteSteeringGateway,
  createAgentNoteSubmissionGateway,
  createAgentNoteUndoGateway,
  createAgentReadingNoteContextGateway,
  createAgentReadingNoteRecoveryGateway,
  createAgentReadingNoteSubmissionGateway,
} from "@research-assistant/data/agent";

import { invokeAgent, runtimeAgentGateway } from "./transport";

export const agentNoteContextGateway = runtimeAgentGateway(
  "agentNoteContextGateway",
  createAgentNoteContextGateway(invokeAgent),
);

export const agentNoteSubmissionGateway = runtimeAgentGateway(
  "agentNoteSubmissionGateway",
  createAgentNoteSubmissionGateway(invokeAgent),
);

export const agentNoteRecoveryGateway = runtimeAgentGateway(
  "agentNoteRecoveryGateway",
  createAgentNoteRecoveryGateway(invokeAgent),
);

export const agentNoteReviewGateway = runtimeAgentGateway(
  "agentNoteReviewGateway",
  createAgentNoteReviewGateway(invokeAgent),
);

export const agentNoteRejectionGateway = runtimeAgentGateway(
  "agentNoteRejectionGateway",
  createAgentNoteRejectionGateway(invokeAgent),
);

export const agentNoteApplicationGateway = runtimeAgentGateway(
  "agentNoteApplicationGateway",
  createAgentNoteApplicationGateway(invokeAgent),
);

export const agentNoteUndoGateway = runtimeAgentGateway(
  "agentNoteUndoGateway",
  createAgentNoteUndoGateway(invokeAgent),
);

export const agentReadingNoteContextGateway = runtimeAgentGateway(
  "agentReadingNoteContextGateway",
  createAgentReadingNoteContextGateway(invokeAgent),
);

export const agentReadingNoteSubmissionGateway = runtimeAgentGateway(
  "agentReadingNoteSubmissionGateway",
  createAgentReadingNoteSubmissionGateway(invokeAgent),
);

export const agentReadingNoteRecoveryGateway = runtimeAgentGateway(
  "agentReadingNoteRecoveryGateway",
  createAgentReadingNoteRecoveryGateway(invokeAgent),
);

export const agentNoteQueueGateway = runtimeAgentGateway(
  "agentNoteQueueGateway",
  createAgentNoteQueueGateway(invokeAgent),
);

export const agentNoteSteeringGateway = createAgentNoteSteeringGateway(invokeAgent);
