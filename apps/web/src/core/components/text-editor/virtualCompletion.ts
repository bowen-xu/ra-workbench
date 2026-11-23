import { autocompletion } from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import { completionIcon } from "./completionIcon";
import "./virtualCompletion.css";

/** Shared CM completion engine with the pinned VS Code list/row-cache adapter. */
export function virtualCompletion(config: NonNullable<Parameters<typeof autocompletion>[0]>): Extension {
  // `virtualize` is provided by the pinned runtime patch, but the upstream
  // CodeMirror declaration does not expose that extension field. Keep the
  // runtime option while checking the public portion against the upstream type.
  const options = { ...config, virtualize: true, icons: false,
    addToOptions: [...(config.addToOptions ?? []), ...(config.icons === false ? [] : [{
      position: 20,
      render: completionIcon,
    }])],
  } as unknown as NonNullable<Parameters<typeof autocompletion>[0]>;
  return autocompletion(options);
}
