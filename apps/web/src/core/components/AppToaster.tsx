import { CircleCheck, Info, Loader2, OctagonX, TriangleAlert, X } from "lucide-react";
import { useEffect, type CSSProperties } from "react";
import { Toaster } from "sonner";
import { replayVisibleNotifications } from "../services/notifications";
import "./AppToaster.css";
import { OverlayHost } from "./overlay/OverlayHost";

const toasterStyle = {
  "--normal-bg": "var(--popover)",
  "--normal-text": "var(--popover-foreground)",
  "--normal-border": "var(--border)",
  "--border-radius": "var(--radius)",
  zIndex: "var(--overlay-surface-level)",
} as CSSProperties;

const toasterIcons = {
  success: <CircleCheck className="app-toast-glyph" aria-hidden="true" />,
  info: <Info className="app-toast-glyph" aria-hidden="true" />,
  warning: <TriangleAlert className="app-toast-glyph" aria-hidden="true" />,
  error: <OctagonX className="app-toast-glyph" aria-hidden="true" />,
  loading: <Loader2 className="app-toast-glyph app-toast-spinner-icon" aria-hidden="true" />,
  close: <X className="app-toast-close-icon" aria-hidden="true" />,
};

export function AppToaster(): React.JSX.Element {
  useEffect(() => replayVisibleNotifications(), []);
  return (
    <OverlayHost>
      <Toaster
        className="app-toaster"
        style={toasterStyle}
        closeButton
        containerAriaLabel="通知"
        duration={4_500}
        expand={false}
        gap={8}
        icons={toasterIcons}
        position="top-right"
        offset={44}
        richColors={false}
        toastOptions={{
          closeButtonAriaLabel: "关闭通知",
          classNames: {
            actionButton: "app-toast-action",
            cancelButton: "app-toast-cancel",
            closeButton: "app-toast-close",
            content: "app-toast-content",
            description: "app-toast-description",
            error: "app-toast-error",
            icon: "app-toast-icon",
            info: "app-toast-info",
            success: "app-toast-success",
            title: "app-toast-title",
            toast: "app-toast",
            warning: "app-toast-warning",
          },
        }}
        visibleToasts={4}
      />
    </OverlayHost>
  );
}
