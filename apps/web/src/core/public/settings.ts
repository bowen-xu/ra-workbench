/** Shared workbench capability; implementation and lifecycle remain owned by Core. */
export { useDeveloperMode } from "../features/settings/DeveloperMode";
export { SystemDocumentDialog } from "../features/system-documents/SystemDocumentDialog";
export { SettingRow, SettingGroup } from "../features/settings/SettingsLayout";
export { formatShortcut, isShortcutMac } from "../features/settings/keyboardShortcuts";
export { SystemDocumentApprovalPanel } from "../features/system-documents/SystemDocumentApprovalPanel";
export { systemDocumentGateway, type BubbledSystemDocumentApproval } from "../services/systemDocumentGateway";
export { useShortcutBindings } from "../features/settings/ShortcutPreferences";
