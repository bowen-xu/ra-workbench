import capabilities from '@research-assistant/workbench-capabilities/capabilities.json' with {type: 'json'};

/** The same Workbench-owned data is used by Core's installation preflight. */
export const coreCapabilities = capabilities.common;
export const desktopCoreCapabilities = [...coreCapabilities, ...capabilities.desktopOnly];
