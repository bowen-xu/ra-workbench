import type { ReactNode } from "react";

export interface WorkbenchLayoutProps {
  readonly toolbar?: ReactNode;
  readonly navigation?: ReactNode;
  /** Stays at the very end of the sidebar. */
  readonly endNavigation?: ReactNode;
  readonly writingFocused: boolean;
  /** The application supplies its document presentation provider and main slot. */
  readonly children?: ReactNode;
}

/** Production workbench frame. Domain selection and all actions stay with the
 * application; an empty frame does not discover or initialize plugins. */
export function WorkbenchLayout({toolbar, navigation, endNavigation, writingFocused, children}: WorkbenchLayoutProps): React.JSX.Element {
  return <div className="app-window">
    {toolbar}
    <div className="app-shell" data-writing-focused={writingFocused}>
      <aside className="app-sidebar" id="app-sidebar" aria-label="主导航">
        <div className="brand"><span className="brand-mark" aria-hidden="true" /></div>
        <nav className="nav-list">{navigation}</nav>
        <div className="sidebar-footer">{endNavigation}</div>
      </aside>
      {children}
    </div>
  </div>;
}
