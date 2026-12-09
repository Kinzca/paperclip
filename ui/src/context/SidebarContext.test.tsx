// @vitest-environment jsdom

import { AppearanceProvider } from "./AppearanceContext";
import { APPEARANCE_STORAGE_KEY } from "@/lib/appearance";

import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarProvider, useSidebar } from "./SidebarContext";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let capturedValue: ReturnType<typeof useSidebar> | null = null;

function Capture() {
  capturedValue = useSidebar();
  return null;
}

function act(callback: () => void) {
  flushSync(callback);
}

function renderProvider(): { root: Root; host: HTMLDivElement } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <AppearanceProvider>
        <SidebarProvider><Capture /></SidebarProvider>
      </AppearanceProvider>,
    );
  });
  return { root, host };
}

describe("SidebarContext", () => {
  let active: { root: Root; host: HTMLDivElement } | null = null;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("paperclip.sidebar.collapsed", "1");
    capturedValue = null;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 1280,
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    if (active) {
      act(() => active!.root.unmount());
      active.host.remove();
      active = null;
    }
    localStorage.clear();
  });

  it("keeps the global navigation expanded even when legacy collapsed state exists", () => {
    active = renderProvider();

    expect(capturedValue?.collapsed).toBe(false);
    expect(capturedValue?.collapseLocked).toBe(false);
    expect(capturedValue?.peeking).toBe(false);
  });

  it("keeps the legacy collapse API inert", () => {
    active = renderProvider();

    act(() => capturedValue?.setCollapsed(true));
    act(() => capturedValue?.toggleCollapsed());
    act(() => capturedValue?.setForceCollapsed(true));
    act(() => capturedValue?.setPeeking(true));

    expect(capturedValue?.collapsed).toBe(false);
    expect(capturedValue?.collapseLocked).toBe(false);
    expect(capturedValue?.peeking).toBe(false);
  });

  it("tracks route requests for compatibility without collapsing the navigation", () => {
    active = renderProvider();

    act(() => capturedValue?.setRouteRequestsCollapsed(true));

    expect(capturedValue?.routeRequestsCollapsed).toBe(true);
    expect(capturedValue?.collapsed).toBe(false);
  });

  it("retains sidebarOpen and toggleSidebar for the mobile drawer", () => {
    active = renderProvider();
    const initial = capturedValue?.sidebarOpen;

    act(() => capturedValue?.toggleSidebar());

    expect(capturedValue?.sidebarOpen).toBe(!initial);
  });
  it("persists both sidebars independently and ignores Cmd+B in inputs", () => {
    active = renderProvider();
    act(() => capturedValue?.toggleChatSidebar());
    expect(capturedValue?.sidebarOpen).toBe(true);
    expect(capturedValue?.chatSidebarOpen).toBe(false);
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true })));
    expect(capturedValue?.sidebarOpen).toBe(false);
    expect(localStorage.getItem("paperclip.sidebar.open")).toBe("0");
    expect(localStorage.getItem("paperclip.chat-sidebar.open")).toBe("0");
    const input = document.createElement("input"); document.body.append(input);
    act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true })));
    expect(capturedValue?.sidebarOpen).toBe(false);
    input.remove();
    act(() => active!.root.unmount()); active.host.remove(); active = renderProvider();
    expect(capturedValue?.sidebarOpen).toBe(false);
    expect(capturedValue?.chatSidebarOpen).toBe(false);
  });

  it("keeps Classic Studio wide when opening Chat", () => {
    active = renderProvider();
    act(() => capturedValue?.setChatRoute(true));
    expect(capturedValue?.collapsed).toBe(false);
    expect(capturedValue?.sidebarOpen).toBe(true);
  });

  it("uses Cmd/Ctrl+B only for the Desktop Minimal drawer", () => {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify({ preset: "desktop-minimal" }));
    active = renderProvider();

    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true })));
    expect(capturedValue?.sidebarOpen).toBe(true);
    expect(capturedValue?.contextualSidebarOpen).toBe(true);

    act(() => capturedValue?.setContextualRoute(true));
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true })));
    expect(capturedValue?.contextualSidebarOpen).toBe(false);
    expect(capturedValue?.sidebarOpen).toBe(true);
    expect(capturedValue?.collapsed).toBe(true);

    act(() => capturedValue?.setChatRoute(true));
    expect(capturedValue?.contextualSidebarOpen).toBe(true);
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true })));
    expect(capturedValue?.chatSidebarOpen).toBe(false);
    expect(capturedValue?.sidebarOpen).toBe(true);
  });
});
