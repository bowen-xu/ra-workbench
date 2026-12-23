// @vitest-environment happy-dom

import { act, createRef, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ControlHint } from "./ControlHint";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function visibleHint(): Element | null {
  return document.querySelector('[role="tooltip"]:not([hidden])');
}

it("keeps the anchor identity and handlers when an optional hint appears or disappears", async () => {
  const onClick = vi.fn();
  const render = (content: string | undefined) => root.render(<ControlHint content={content}><button onClick={onClick}>操作</button></ControlHint>);
  await act(async () => render(undefined));
  const button = container.querySelector("button")!;
  await act(async () => {
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()).toBeNull();
  await act(async () => render("失败详情"));
  expect(container.querySelector("button")).toBe(button);
  await act(async () => {
    button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()?.textContent).toBe("失败详情");
  await act(async () => render(undefined));
  expect(visibleHint()).toBeNull();
  expect(container.querySelector("button")).toBe(button);
  await act(async () => button.click());
  expect(onClick).toHaveBeenCalledOnce();
});

it("does not render hidden content during parent updates and shows the latest hint", async () => {
  const renderContent = vi.fn();
  function Content({ label }: { readonly label: string }) { renderContent(); return <span>{label}</span>; }
  const hint = (label: string) => <ControlHint content={<Content label={label} />}><button>操作</button></ControlHint>;
  await act(async () => root.render(hint("旧提示")));
  for (let index = 0; index < 20; index++) await act(async () => root.render(hint("最新提示")));
  expect(renderContent).not.toHaveBeenCalled();
  await act(async () => {
    container.querySelector("button")?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    container.querySelector("button")?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()?.textContent).toBe("最新提示");
});

it.each([false, true])("hides immediately when leaving the anchor for the hint (wrap=%s)", async wrap => {
  const onMouseLeave = vi.fn();
  await act(async () => root.render(<ControlHint content="提示" wrap={wrap}><button onMouseLeave={onMouseLeave}>操作</button></ControlHint>));
  const anchor = container.querySelector(wrap ? ".control-hint-anchor" : "button");
  expect(anchor).not.toBeNull();
  await act(async () => {
    anchor?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    anchor?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(350);
  });
  const hint = visibleHint();
  expect(hint?.textContent).toBe("提示");
  await act(async () => {
    container.querySelector("button")?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: hint }));
  });
  expect(visibleHint()).toBeNull();
  expect(onMouseLeave).toHaveBeenCalledOnce();
  await act(async () => {
    hint?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()).toBeNull();
});

it("cancels delayed appearance when leaving before the hint opens", async () => {
  await act(async () => root.render(<ControlHint content="提示"><button>操作</button></ControlHint>));
  const anchor = container.querySelector("button");
  await act(async () => {
    anchor?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    anchor?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(100);
    anchor?.dispatchEvent(new MouseEvent("mouseleave"));
    anchor?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()).toBeNull();
});

it("keeps keyboard hints until focus leaves the control", async () => {
  await act(async () => root.render(<><ControlHint content="提示"><button>操作</button></ControlHint><button>其他</button></>));
  const buttons = container.querySelectorAll("button");
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    buttons[0]?.focus();
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()?.textContent).toBe("提示");
  await act(async () => buttons[0]?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })));
  expect(visibleHint()?.textContent).toBe("提示");
  await act(async () => {
    buttons[1]?.focus();
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()).toBeNull();
});

it("mounts 0 tooltips, 0 overlay portals, and O(1) document listeners for 50 idle ControlHints", async () => {
  // Warm up the singleton document modality tracker on a single idle ControlHint first.
  await act(async () => root.render(<ControlHint content="预热"><button>预热</button></ControlHint>));
  expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(0);
  expect(document.querySelectorAll("[data-overlay-portal]")).toHaveLength(0);

  const docAddSpy = vi.spyOn(document, "addEventListener");
  const winAddSpy = vi.spyOn(window, "addEventListener");
  try {
    await act(async () => root.render(
      <div>
        {Array.from({ length: 50 }, (_, index) => (
          <ControlHint key={index} content={`提示 ${index}`}>
            <button>操作 {index}</button>
          </ControlHint>
        ))}
      </div>,
    ));

    expect(container.querySelectorAll("button")).toHaveLength(50);
    expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(0);
    expect(document.querySelectorAll("[data-overlay-portal]")).toHaveLength(0);
    expect(docAddSpy).not.toHaveBeenCalled();
    expect(winAddSpy).not.toHaveBeenCalled();
    for (const button of container.querySelectorAll("button")) {
      expect(button.getAttribute("aria-describedby")).toBeNull();
    }
  } finally {
    docAddSpy.mockRestore();
    winAddSpy.mockRestore();
  }
});

it("does not mount tooltips or register Ariakit listeners on quick pass-through (< 300ms)", async () => {
  await act(async () => root.render(
    <div>
      {Array.from({ length: 10 }, (_, index) => (
        <ControlHint key={index} content={`快速划过 ${index}`}>
          <button>按钮 {index}</button>
        </ControlHint>
      ))}
    </div>,
  ));

  const docAddSpy = vi.spyOn(document, "addEventListener");
  const winAddSpy = vi.spyOn(window, "addEventListener");
  try {
    const buttons = Array.from(container.querySelectorAll("button"));
    for (const button of buttons) {
      await act(async () => {
        button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
        await vi.advanceTimersByTimeAsync(150);
        button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
      });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(0);
    expect(document.querySelectorAll("[data-overlay-portal]")).toHaveLength(0);
    expect(docAddSpy).not.toHaveBeenCalled();
    expect(winAddSpy).not.toHaveBeenCalled();
  } finally {
    docAddSpy.mockRestore();
    winAddSpy.mockRestore();
  }
});

it("shows after 300ms hover and on Tab focus with aria-describedby, shortcut, custom class, and Escape dismissal", async () => {
  await act(async () => root.render(
    <>
      <ControlHint content="保存文档" shortcut="⌘S" tooltipClassName="custom-hint">
        <button aria-describedby="existing-desc">保存</button>
      </ControlHint>
      <button>下一个</button>
    </>,
  ));

  const buttons = container.querySelectorAll("button");
  const button = buttons[0]!;
  expect(button.getAttribute("aria-describedby")).toBe("existing-desc");

  // Hover < 300ms does not open yet.
  await act(async () => {
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(299);
  });
  expect(visibleHint()).toBeNull();
  expect(button.getAttribute("aria-describedby")).toBe("existing-desc");

  // Reaching 300ms mounts the tooltip and binds aria-describedby without replacing the button node.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  const hoverHint = visibleHint();
  expect(hoverHint).not.toBeNull();
  expect(hoverHint?.classList.contains("control-hint")).toBe(true);
  expect(hoverHint?.classList.contains("custom-hint")).toBe(true);
  expect(hoverHint?.querySelector(".control-hint-content")?.textContent).toBe("保存文档");
  expect(hoverHint?.querySelector("kbd")?.textContent).toBe("⌘S");
  expect(hoverHint?.id).toBeTruthy();
  expect(button.getAttribute("aria-describedby")).toBe(`existing-desc ${hoverHint!.id}`);
  expect(container.querySelectorAll("button")[0]).toBe(button);

  // Escape dismisses and cleans up portal & aria-describedby.
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(visibleHint()).toBeNull();
  expect(document.querySelectorAll("[data-overlay-portal]")).toHaveLength(0);
  expect(button.getAttribute("aria-describedby")).toBe("existing-desc");

  // Pointer focus should NOT trigger keyboard hint.
  await act(async () => {
    document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    button.focus();
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()).toBeNull();

  // Keyboard Tab focus shows immediately and binds aria-describedby, then cleans up on blur.
  await act(async () => {
    buttons[1]!.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    button.focus();
  });
  const focusHint = visibleHint();
  expect(focusHint).not.toBeNull();
  expect(focusHint?.id).toBeTruthy();
  expect(button.getAttribute("aria-describedby")).toBe(`existing-desc ${focusHint!.id}`);
  expect(container.querySelectorAll("button")[0]).toBe(button);

  await act(async () => {
    buttons[1]!.focus();
  });
  expect(visibleHint()).toBeNull();
  expect(document.querySelectorAll("[data-overlay-portal]")).toHaveLength(0);
  expect(button.getAttribute("aria-describedby")).toBe("existing-desc");
  expect(container.querySelectorAll("button")[0]).toBe(button);
});

it("preserves child ref and all child event callbacks across idle and active transitions", async () => {
  const buttonRef = createRef<HTMLButtonElement>();
  const onMouseOver = vi.fn();
  const onMouseMove = vi.fn();
  const onMouseLeave = vi.fn();
  const onFocus = vi.fn();
  const onBlur = vi.fn();
  const onClick = vi.fn();
  const onKeyDown = vi.fn();

  await act(async () => root.render(
    <>
      <ControlHint content="编辑">
        <button
          ref={buttonRef}
          onMouseOver={onMouseOver}
          onMouseMove={onMouseMove}
          onMouseLeave={onMouseLeave}
          onFocus={onFocus}
          onBlur={onBlur}
          onClick={onClick}
          onKeyDown={onKeyDown}
        >
          编辑
        </button>
      </ControlHint>
      <button>其他</button>
    </>,
  ));

  const button = container.querySelectorAll("button")[0]!;
  expect(buttonRef.current).toBe(button);

  await act(async () => {
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(visibleHint()?.textContent).toBe("编辑");
  expect(buttonRef.current).toBe(button);
  expect(onMouseOver).toHaveBeenCalledOnce();
  expect(onMouseMove).toHaveBeenCalledOnce();

  await act(async () => {
    button.click();
    button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  });
  expect(visibleHint()).toBeNull();
  expect(onClick).toHaveBeenCalledOnce();
  expect(onMouseLeave).toHaveBeenCalledOnce();

  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    button.focus();
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    container.querySelectorAll("button")[1]!.focus();
  });
  expect(visibleHint()).toBeNull();
  expect(onFocus).toHaveBeenCalledOnce();
  expect(onKeyDown).toHaveBeenCalledOnce();
  expect(onBlur).toHaveBeenCalledOnce();
  expect(buttonRef.current).toBe(button);
  expect(container.querySelectorAll("button")[0]).toBe(button);
});

it("portals inside a native dialog and cleans up hint portal cleanly under StrictMode", async () => {
  await act(async () => root.render(
    <StrictMode>
      <dialog open>
        <ControlHint content="弹窗内提示">
          <button>弹窗按钮</button>
        </ControlHint>
      </dialog>
    </StrictMode>,
  ));

  const dialog = container.querySelector("dialog")!;
  const button = dialog.querySelector("button")!;
  expect(dialog.querySelectorAll("[data-overlay-portal]")).toHaveLength(0);

  await act(async () => {
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
  });

  const hint = visibleHint();
  expect(hint?.textContent).toBe("弹窗内提示");
  const portal = hint?.closest('[data-overlay-portal="hint"]');
  expect(portal).not.toBeNull();
  expect(dialog.contains(portal!)).toBe(true);

  await act(async () => {
    button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  });
  expect(visibleHint()).toBeNull();
  expect(document.querySelectorAll("[data-overlay-portal]")).toHaveLength(0);
});

it("lazily mounts tooltip only after first hover while keeping anchor identity across 50 controls", async () => {
  const renderedHints = vi.fn();
  function LazyContent({ index }: { readonly index: number }) {
    renderedHints(index);
    return <span>{`提示 ${index}`}</span>;
  }

  await act(async () => {
    root.render(
      <div>
        {Array.from({ length: 50 }, (_, index) => (
          <ControlHint key={index} content={<LazyContent index={index} />}>
            <button data-index={index}>{`按钮 ${index}`}</button>
          </ControlHint>
        ))}
      </div>,
    );
  });

  // Before any hover/focus: zero tooltip elements and zero hint content renders.
  expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(0);
  expect(renderedHints).not.toHaveBeenCalled();

  const targetButton = container.querySelector<HTMLButtonElement>('button[data-index="17"]')!;
  await act(async () => {
    targetButton.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(350);
  });

  expect(container.querySelector('button[data-index="17"]')).toBe(targetButton);
  expect(visibleHint()?.textContent).toBe("提示 17");
  expect(renderedHints).toHaveBeenCalledWith(17);
});

it("does not show keyboard hint when focus is restored after pointerdown on another element", async () => {
  await act(async () => root.render(
    <>
      <ControlHint content="更多操作"><button>触发器</button></ControlHint>
      <button>菜单项</button>
    </>,
  ));

  const [trigger, menuItem] = Array.from(container.querySelectorAll("button"));
  // Start in keyboard modality, then click a different element (simulating menu item selection).
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    menuItem!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    trigger!.focus();
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()).toBeNull();
  expect(trigger!.getAttribute("aria-describedby")).toBeNull();

  // Also verify mousedown resets keyboard modality for restored focus.
  await act(async () => {
    menuItem!.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    menuItem!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    trigger!.focus();
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()).toBeNull();
});

it("does not enter keyboard modality or reopen hint when focus is restored after Escape", async () => {
  await act(async () => root.render(
    <>
      <ControlHint content="更多操作"><button>触发器</button></ControlHint>
      <button>外部</button>
    </>,
  ));

  const [trigger, other] = Array.from(container.querySelectorAll("button"));
  // Mouse opens menu (pointer modality), Escape closes menu and restores focus to trigger.
  await act(async () => {
    trigger!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    other!.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    trigger!.focus();
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()).toBeNull();

  // Even from keyboard modality, pressing Escape and restoring focus must not immediately pop a tooltip.
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    other!.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    trigger!.focus();
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(visibleHint()).toBeNull();
});

it("dismisses an active hover hint immediately when clicking the control while invoking child onClick", async () => {
  const onClick = vi.fn();
  await act(async () => root.render(
    <ControlHint content="更多操作">
      <button onClick={onClick}>触发器</button>
    </ControlHint>,
  ));

  const button = container.querySelector("button")!;
  await act(async () => {
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(visibleHint()?.textContent).toBe("更多操作");

  await act(async () => {
    button.click();
  });
  expect(onClick).toHaveBeenCalledOnce();
  expect(visibleHint()).toBeNull();
  expect(document.querySelectorAll("[data-overlay-portal]")).toHaveLength(0);
  expect(button.getAttribute("aria-describedby")).toBeNull();
});
