import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import type { AgentComposerInputHandle } from "../../../public/agentSubmission/AgentComposerTextInput";

export interface AgentPanelFocusController {
  readonly captureSendFocus: () => void;
  readonly cancelSendFocus: () => void;
  readonly requestTriggerFocusOnClose: () => void;
}

export function useAgentPanelFocusController(options: {
  readonly open: boolean;
  readonly sendScope: string;
  readonly isSubmitting: boolean;
  readonly composerDisabled: boolean;
  readonly inputDisabled: boolean;
  readonly composerRef: RefObject<AgentComposerInputHandle | null>;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
}): AgentPanelFocusController {
  const {
    open,
    sendScope,
    isSubmitting,
    composerDisabled,
    inputDisabled,
    composerRef,
    triggerRef,
  } = options;

  const sendFocus = useRef<{
    scope: string;
    active: Element | null;
    waiting: boolean;
    canceled: boolean;
  } | null>(null);
  const restoreTriggerFocus = useRef(false);

  useLayoutEffect(() => {
    const intent = sendFocus.current;
    if (!intent) return;
    if (!open || intent.scope !== sendScope) {
      sendFocus.current = null;
      return;
    }
    if (isSubmitting) {
      intent.waiting = true;
      return;
    }
    if (!intent.waiting) return;
    sendFocus.current = null;
    const active = document.activeElement;
    const inputElement =
      composerRef.current?.element ??
      (composerRef.current instanceof HTMLElement ? composerRef.current : null);
    const otherModalOpen = Array.from(
      document.querySelectorAll('dialog[open], [aria-modal="true"]'),
    ).some(modal => !inputElement || !modal.contains(inputElement));
    if (
      !intent.canceled &&
      !composerDisabled &&
      !inputDisabled &&
      !otherModalOpen &&
      (active === document.body ||
        active === intent.active ||
        active === composerRef.current?.element ||
        active === composerRef.current)
    ) {
      composerRef.current?.focus();
    }
  }, [open, sendScope, isSubmitting, composerDisabled, inputDisabled, composerRef]);

  useEffect(() => {
    const userMoved = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('[data-action="cancel-send"]')) {
        return;
      }
      if (sendFocus.current) {
        sendFocus.current.canceled = true;
      }
    };
    document.addEventListener("pointerdown", userMoved, true);
    document.addEventListener("mousedown", userMoved, true);
    document.addEventListener("touchstart", userMoved, true);
    document.addEventListener("focusin", userMoved, true);
    window.addEventListener("blur", userMoved);
    return () => {
      document.removeEventListener("pointerdown", userMoved, true);
      document.removeEventListener("mousedown", userMoved, true);
      document.removeEventListener("touchstart", userMoved, true);
      document.removeEventListener("focusin", userMoved, true);
      window.removeEventListener("blur", userMoved);
    };
  }, []);

  useEffect(() => {
    if (open) {
      composerRef.current?.focus();
    } else if (restoreTriggerFocus.current) {
      restoreTriggerFocus.current = false;
      triggerRef.current?.focus();
    }
  }, [open, composerRef, triggerRef]);

  return {
    captureSendFocus() {
      sendFocus.current = {
        scope: sendScope,
        active: document.activeElement,
        waiting: false,
        canceled: false,
      };
    },
    cancelSendFocus() {
      sendFocus.current = null;
    },
    requestTriggerFocusOnClose() {
      restoreTriggerFocus.current = true;
    },
  };
}
