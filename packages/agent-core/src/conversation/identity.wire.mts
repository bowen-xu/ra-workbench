/** One-time generated Serde boundary from packages/agent-core/src/conversation/identity.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export type ConversationId = string;

export const ConversationIdSerde = defineSerde<ConversationId>({kind:'uuid'});

export type WriterId = string;

export const WriterIdSerde = defineSerde<WriterId>({kind:'uuid'});
