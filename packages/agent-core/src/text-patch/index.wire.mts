/** One-time generated Serde boundary from packages/agent-core/src/text_patch/mod.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export const MAX_PATCH_BYTES = 1024 * 1024;

export const MAX_PATCH_FILES = 128;
