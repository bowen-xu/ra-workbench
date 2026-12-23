// @vitest-environment happy-dom
import { act as reactAct, createRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ActionMenu, ActionMenuItem } from "./ActionMenu";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushAct(callback: () => unknown): Promise<void> {
  await reactAct(async () => { await callback(); });
  await reactAct(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
}

async function pressKey(key: string): Promise<void> {
  await flushAct(() => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await flushAct(() => root.unmount());
  container.remove();
});

it("does not render closed command content and opens with the latest action", async () => {
  const renderContent = vi.fn(), first = vi.fn(), latest = vi.fn();
  function Content({ action }: { readonly action: () => void }) {
    renderContent();
    return <ActionMenuItem onClick={action}>执行最新操作</ActionMenuItem>;
  }
  const menu = (open: boolean, action: () => void) => <ActionMenu label="更多操作" trigger="菜单" className="test-menu" open={open}>
    <Content action={action} />
  </ActionMenu>;
  await flushAct(() => root.render(menu(false, first)));
  for (let index = 0; index < 20; index++) await flushAct(() => root.render(menu(false, latest)));
  expect(renderContent).not.toHaveBeenCalled();
  await flushAct(() => root.render(menu(true, latest)));
  const action = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent === "执行最新操作");
  expect(action).toBeDefined();
  await flushAct(() => action!.click());
  expect(latest).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
  await flushAct(() => root.render(menu(false, latest)));
  expect(document.querySelector('[role="menuitem"]')).toBeNull();
});

it("retains stateful picker content across closing when its host requests it", async () => {
  const initialize = vi.fn();
  function Picker() {
    const [value, setValue] = useState(() => { initialize(); return 0; });
    return <ActionMenuItem hideOnClick={false} onClick={() => setValue(previous => previous + 1)}>选择 {value}</ActionMenuItem>;
  }
  const menu = (open: boolean) => <ActionMenu keepMounted label="资源选择" trigger="选择" className="test-menu" open={open}><Picker /></ActionMenu>;
  await flushAct(() => root.render(menu(true)));
  await flushAct(() => (document.querySelector('[role="menuitem"]') as HTMLButtonElement).click());
  await flushAct(() => root.render(menu(false)));
  await flushAct(() => root.render(menu(true)));
  expect(document.querySelector('[role="menuitem"]')?.textContent).toBe("选择 1");
  expect(initialize).toHaveBeenCalledOnce();
});

it("mounts zero menu DOM, items, or portals for 50 closed ActionMenus and cleans up after closing", async () => {
  const renderItems = vi.fn();
  function RowItems({ index }: { readonly index: number }) {
    renderItems(index);
    return <>
      <ActionMenuItem>打开 {index}</ActionMenuItem>
      <ActionMenuItem>删除 {index}</ActionMenuItem>
    </>;
  }
  await flushAct(() => root.render(
    <div>
      {Array.from({ length: 50 }, (_, index) => (
        <ActionMenu key={index} label={`更多操作 ${index}`} trigger="…" className="row-menu">
          <RowItems index={index} />
        </ActionMenu>
      ))}
    </div>,
  ));

  const triggers = container.querySelectorAll<HTMLButtonElement>('[aria-haspopup="menu"]');
  expect(triggers).toHaveLength(50);
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0);
  expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
  expect(document.querySelectorAll('[data-overlay-portal]')).toHaveLength(0);
  expect(renderItems).not.toHaveBeenCalled();
  for (const trigger of triggers) {
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  }

  await flushAct(() => triggers[12]!.click());
  expect(triggers[12]!.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
  expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
  expect(renderItems).toHaveBeenCalledWith(12);

  await flushAct(() => triggers[12]!.click());
  expect(triggers[12]!.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0);
  expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
  expect(document.querySelectorAll('[data-overlay-portal]')).toHaveLength(0);
});

it("preserves trigger DOM identity, refs, and custom triggerRender handlers across open/close cycles", async () => {
  const triggerRef = createRef<HTMLButtonElement>();
  const renderRef = createRef<HTMLButtonElement>();
  const onRenderClick = vi.fn();
  const onSetOpen = vi.fn();

  function ControlledHarness() {
    const [open, setOpen] = useState(false);
    return <>
      <button type="button" id="toggle-controlled" onClick={() => setOpen(v => !v)}>切换受控</button>
      <ActionMenu
        label="自定义触发器"
        trigger="菜单"
        className="custom-menu"
        triggerClassName="host-trigger"
        triggerRef={triggerRef}
        triggerRender={<button type="button" ref={renderRef} className="extra-trigger" onClick={onRenderClick} />}
        open={open}
        setOpen={next => { onSetOpen(next); setOpen(next); }}
      >
        <ActionMenuItem>第一项</ActionMenuItem>
      </ActionMenu>
    </>;
  }

  await flushAct(() => root.render(<ControlledHarness />));
  const initialButton = container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  expect(initialButton).not.toBeNull();
  expect(triggerRef.current).toBe(initialButton);
  expect(renderRef.current).toBe(initialButton);
  expect(initialButton.className).toContain("host-trigger");
  expect(initialButton.className).toContain("extra-trigger");
  expect(initialButton.getAttribute("aria-expanded")).toBe("false");

  // Click open & click close
  await flushAct(() => initialButton.click());
  expect(onRenderClick).toHaveBeenCalledTimes(1);
  expect(onSetOpen).toHaveBeenLastCalledWith(true);
  expect(container.querySelector('[aria-haspopup="menu"]')).toBe(initialButton);
  expect(triggerRef.current).toBe(initialButton);
  expect(initialButton.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[role="menu"]')).not.toBeNull();

  await flushAct(() => initialButton.click());
  expect(onRenderClick).toHaveBeenCalledTimes(2);
  expect(onSetOpen).toHaveBeenLastCalledWith(false);
  expect(container.querySelector('[aria-haspopup="menu"]')).toBe(initialButton);
  expect(triggerRef.current).toBe(initialButton);
  expect(initialButton.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[role="menu"]')).toBeNull();

  // Programmatic controlled open -> close
  const toggleBtn = container.querySelector<HTMLButtonElement>("#toggle-controlled")!;
  await flushAct(() => toggleBtn.click());
  expect(container.querySelector('[aria-haspopup="menu"]')).toBe(initialButton);
  expect(initialButton.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[role="menu"]')).not.toBeNull();

  await flushAct(() => toggleBtn.click());
  expect(container.querySelector('[aria-haspopup="menu"]')).toBe(initialButton);
  expect(initialButton.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("supports ArrowUp, ArrowDown, Enter, Space, Home, End navigation and restores focus on Escape", async () => {
  await flushAct(() => root.render(
    <ActionMenu label="键盘菜单" trigger="操作" className="kbd-menu">
      <ActionMenuItem>首项</ActionMenuItem>
      <ActionMenuItem disabled>禁用项</ActionMenuItem>
      <ActionMenuItem>末项</ActionMenuItem>
    </ActionMenu>,
  ));

  const trigger = container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;

  // ArrowUp opens and focuses last enabled item
  await flushAct(() => trigger.focus());
  await pressKey("ArrowUp");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement?.textContent).toBe("末项");

  // Home -> ArrowDown skips disabled item -> End -> Escape restores focus to trigger
  await pressKey("Home");
  expect(document.activeElement?.textContent).toBe("首项");
  await pressKey("ArrowDown");
  expect(document.activeElement?.textContent).toBe("末项");
  await pressKey("ArrowUp");
  expect(document.activeElement?.textContent).toBe("首项");
  await pressKey("End");
  expect(document.activeElement?.textContent).toBe("末项");
  await pressKey("Escape");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(container.querySelector('[aria-haspopup="menu"]')).toBe(trigger);

  // ArrowDown opens and focuses first enabled item
  await pressKey("ArrowDown");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement?.textContent).toBe("首项");
  await pressKey("Escape");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);

  // Enter opens and focuses first enabled item
  await pressKey("Enter");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement?.textContent).toBe("首项");
  await pressKey("Escape");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);

  // Space opens and focuses first enabled item
  await pressKey(" ");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement?.textContent).toBe("首项");
  await pressKey("Escape");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
});

it("survives WebKit null-target focusout, executes item once, and dismisses on outside focus or pointerdown", async () => {
  const action = vi.fn();
  await flushAct(() => root.render(
    <>
      <ActionMenu label="文件操作" trigger="文件" className="file-menu">
        <ActionMenuItem onClick={action}>保存当前文件</ActionMenuItem>
        <ActionMenuItem>其他操作</ActionMenuItem>
      </ActionMenu>
      <button type="button" id="outside">外部按钮</button>
    </>,
  ));

  const trigger = container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  const outside = container.querySelector<HTMLButtonElement>("#outside")!;

  // Open, focus trigger, dispatch WebKit null-target focusout -> stays open, item still runs once and restores focus
  await flushAct(() => trigger.click());
  await flushAct(() => trigger.focus());
  await flushAct(() => {
    document.activeElement?.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
  });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[role="menu"]')).not.toBeNull();

  const saveItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent === "保存当前文件")!;
  await flushAct(() => saveItem.click());
  expect(action).toHaveBeenCalledTimes(1);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);

  // Dismisses on actual outside focus without stealing focus back
  await flushAct(() => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  await flushAct(() => outside.focus());
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(outside);

  // Dismisses on outside pointerdown without stealing focus back
  await flushAct(() => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  await flushAct(() => {
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("ignores open interactions when disabled and preserves nested submenu clicks", async () => {
  const nestedAction = vi.fn();
  await flushAct(() => root.render(
    <>
      <ActionMenu label="禁用菜单" trigger="禁用" className="disabled-menu" disabled>
        <ActionMenuItem>不可达</ActionMenuItem>
      </ActionMenu>
      <ActionMenu label="主菜单" trigger="主菜单" className="parent-menu">
        <ActionMenu label="子菜单" trigger="子菜单" className="child-menu">
          <ActionMenuItem onClick={nestedAction}>子操作</ActionMenuItem>
        </ActionMenu>
      </ActionMenu>
    </>,
  ));

  const disabledTrigger = container.querySelector<HTMLButtonElement>(".disabled-menu [aria-haspopup='menu']")!;
  await flushAct(() => disabledTrigger.click());
  await flushAct(() => disabledTrigger.focus());
  await pressKey("ArrowDown");
  await pressKey("Enter");
  await pressKey(" ");
  expect(disabledTrigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[role="menu"]')).toBeNull();

  const parentTrigger = container.querySelector<HTMLButtonElement>(".parent-menu [aria-haspopup='menu']")!;
  await flushAct(() => parentTrigger.click());
  const submenuTrigger = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === "子菜单")!;
  expect(submenuTrigger).toBeDefined();
  await flushAct(() => submenuTrigger.click());
  const nestedItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent === "子操作")!;
  expect(nestedItem).toBeDefined();

  // Pointerdown inside submenu must not prematurely dismiss parent menu before click runs
  await flushAct(() => {
    nestedItem.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    nestedItem.click();
  });
  expect(nestedAction).toHaveBeenCalledTimes(1);
  expect(parentTrigger.getAttribute("aria-expanded")).toBe("false");
});

it("synchronously restores focus on Escape from menu container or item without triggering ControlHint tooltip", async () => {
  await flushAct(() => root.render(
    <ActionMenu label="稿件操作" trigger="…" className="row-menu" portal>
      <ActionMenuItem>复制稿件</ActionMenuItem>
      <ActionMenuItem>归档</ActionMenuItem>
    </ActionMenu>,
  ));

  const trigger = container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;

  // Simulate mouse click open (detail: 1 -> container focus) and press Escape while [role="menu"] owns focus
  await flushAct(() => {
    trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    trigger.focus();
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
  const menuEl = document.querySelector<HTMLElement>('[role="menu"]')!;
  expect(menuEl).not.toBeNull();
  await flushAct(() => menuEl.focus());
  expect(document.activeElement).toBe(menuEl);

  // Press Escape and verify focus is restored immediately in the same commit without relying on rAF
  await reactAct(async () => {
    menuEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector('[aria-haspopup="menu"]')).toBe(trigger);
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();

  // Repeat with focus explicitly on a [role="menuitem"]
  await flushAct(() => {
    trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    trigger.focus();
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
  const firstItem = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
  expect(firstItem).not.toBeNull();
  await flushAct(() => firstItem.focus());
  expect(document.activeElement).toBe(firstItem);

  await reactAct(async () => {
    firstItem.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

it("does not steal focus from an external input opened by a menu item and respects custom autoFocusOnHide", async () => {
  const customFocusTargetRef = createRef<HTMLButtonElement>();
  const autoFocusSpy = vi.fn((_el: HTMLElement | null) => false);

  function Harness() {
    const [editing, setEditing] = useState(false);
    return <>
      <ActionMenu label="重命名菜单" trigger="重命名菜单" className="rename-menu">
        <ActionMenuItem onClick={() => setEditing(true)}>重命名</ActionMenuItem>
      </ActionMenu>
      {editing && <input autoFocus aria-label="新名称" />}
      <ActionMenu label="禁用还原" trigger="禁用还原" className="no-focus-menu" autoFocusOnHide={false}>
        <ActionMenuItem>执行</ActionMenuItem>
      </ActionMenu>
      <ActionMenu
        label="自定义还原"
        trigger="自定义还原"
        className="custom-focus-menu"
        autoFocusOnHide={(el) => {
          autoFocusSpy(el);
          return (customFocusTargetRef.current as unknown as boolean);
        }}
      >
        <ActionMenuItem>转焦</ActionMenuItem>
      </ActionMenu>
      <button type="button" ref={customFocusTargetRef} id="custom-focus-target">自定义焦点目标</button>
    </>;
  }

  await flushAct(() => root.render(<Harness />));

  // Clicking item that mounts <input autoFocus> must keep focus on the input
  const renameTrigger = container.querySelector<HTMLButtonElement>(".rename-menu [aria-haspopup='menu']")!;
  await flushAct(() => renameTrigger.click());
  const renameItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent === "重命名")!;
  await flushAct(() => renameItem.click());
  const input = container.querySelector<HTMLInputElement>('input[aria-label="新名称"]')!;
  expect(input).not.toBeNull();
  expect(document.activeElement).toBe(input);

  // autoFocusOnHide={false} must not pull focus back to trigger on Escape
  const noFocusTrigger = container.querySelector<HTMLButtonElement>(".no-focus-menu [aria-haspopup='menu']")!;
  await flushAct(() => noFocusTrigger.click());
  const noFocusItem = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
  await flushAct(() => noFocusItem.focus());
  await pressKey("Escape");
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).not.toBe(noFocusTrigger);

  // autoFocusOnHide callback returning an HTMLElement focuses that element
  const customTrigger = container.querySelector<HTMLButtonElement>(".custom-focus-menu [aria-haspopup='menu']")!;
  await flushAct(() => customTrigger.click());
  const customItem = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
  await flushAct(() => customItem.focus());
  await pressKey("Escape");
  expect(autoFocusSpy).toHaveBeenCalledWith(customTrigger);
  expect(document.activeElement).toBe(customFocusTargetRef.current);
});
