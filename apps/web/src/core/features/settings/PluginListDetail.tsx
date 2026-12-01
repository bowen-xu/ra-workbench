import type {ReactNode} from "react";
import {Box} from "lucide-react";
import "./PluginManagementSettings.css";

/** List and detail of the installed plugins and of the plugin market. */
export function PluginListDetail({label, items, selected, onSelect, empty, busy, children}: {
  readonly label: string;
  readonly items: readonly {readonly id: string; readonly name: string; readonly note: string}[];
  readonly selected: {readonly id: string; readonly name: string; readonly description: string} | undefined;
  readonly onSelect: (id: string) => void;
  readonly empty: string;
  readonly busy: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  return <div className="plugin-settings-layout" aria-busy={busy}>
    <div className="plugin-settings-list" role="group" aria-label={label}>
      {items.map(item => <button key={item.id} type="button" aria-pressed={selected?.id === item.id}
        className="plugin-settings-item" onClick={() => onSelect(item.id)}>
        <Box size={22} aria-hidden="true"/>
        <span><strong>{item.name}</strong><small>{item.note}</small></span>
      </button>)}
      {items.length === 0 && <p className="settings-empty">{empty}</p>}
    </div>
    {selected && <section className="plugin-settings-detail" aria-label="插件详情">
      <header>
        <Box size={30} aria-hidden="true"/>
        <div><h3>{selected.name}</h3><p>{selected.id}</p></div>
      </header>
      <p>{selected.description}</p>
      {children}
    </section>}
  </div>;
}
