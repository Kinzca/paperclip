// @vitest-environment jsdom
import { AgentCharacterActionOverlay } from "@/components/AgentCharacterActionOverlay";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppearanceProvider } from "@/context/AppearanceContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { APPEARANCE_STORAGE_KEY } from "@/lib/appearance";
import { CLIPLAB_PREVIEW_ANIMATIONS } from "@paperclipai/shared";
const setBreadcrumbs = vi.hoisted(() => vi.fn());
vi.mock("@/context/BreadcrumbContext", () => ({ useBreadcrumbs: () => ({ setBreadcrumbs }) }));
import { AppearanceSettings } from "./AppearanceSettings";

vi.mock("@/components/AgentCharacter", () => ({
  AgentCharacter: ({ size, animationOverride, appearance, action }: { size: number; animationOverride: string; appearance: { paletteId: string }; action?: "reading" | "typing" | "inspecting" | "coffee" }) =>
    <span data-size={size} data-animation={animationOverride} data-palette={appearance.paletteId}><AgentCharacterActionOverlay action={action} size={size} /></span>,
}));

let host: HTMLDivElement;
let root: Root;

function render() {
  act(() => root.render(
    <ThemeProvider><AppearanceProvider><AppearanceSettings /></AppearanceProvider></ThemeProvider>,
  ));
}

function choose(label: string, value: string) {
  const trigger = host.querySelector(`[role="combobox"][aria-label="${label}"]`)!;
  const field = trigger.parentElement!.querySelector<HTMLSelectElement>('select[aria-hidden="true"]')!;
  act(() => {
    field.value = value;
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  const html = document.documentElement;
  delete html.dataset.appearance;
  delete html.dataset.radius;
  delete html.dataset.density;
  html.classList.remove("dark");
  html.style.removeProperty("color-scheme");
  vi.unstubAllGlobals();
});

it("defaults to Classic Studio and immediately selects the recommended preset", () => {
  render();
  const html = document.documentElement;
  expect(html.dataset.appearance).toBe("classic-studio");
  const minimal = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes("Desktop Minimal"))!;
  expect(minimal.textContent).toContain("Recommended");
  act(() => minimal.click());
  expect(minimal.getAttribute("aria-pressed")).toBe("true");
  expect(html.dataset.appearance).toBe("desktop-minimal");
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!).preset).toBe("desktop-minimal");
});

it("syncs radius and density to the document and restores both on remount", () => {
  render();
  choose("Corner style", "balanced");
  choose("Interface density", "compact");
  expect(document.documentElement.dataset.radius).toBe("balanced");
  expect(document.documentElement.dataset.density).toBe("compact");
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toMatchObject({
    preset: "classic-studio", radiusScale: "balanced", density: "compact",
  });
  act(() => root.unmount());
  root = createRoot(host);
  render();
  expect(host.querySelector('[aria-label="Corner style"]')?.textContent).toBe("Standard corners");
  expect(host.querySelector('[aria-label="Interface density"]')?.textContent).toBe("Compact");
});

it("can return from an explicit theme to the system preference", () => {
  render();
  choose("Color theme", "light");
  expect(localStorage.getItem("paperclip.theme")).toBe("light");
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  choose("Color theme", "system");
  expect(localStorage.getItem("paperclip.theme")).toBeNull();
  expect(document.documentElement.classList.contains("dark")).toBe(true);
});

it("previews all nine native animation states, palettes, and pokes", () => {
  render();
  const savedAppearance = localStorage.getItem(APPEARANCE_STORAGE_KEY);
  const stage = host.querySelector('[data-size="112"]')!;
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Pet animation states"] button')];
  expect(buttons.map(button => button.textContent)).toEqual(CLIPLAB_PREVIEW_ANIMATIONS.map(item => item.label));
  for (const [index, button] of buttons.entries()) {
    const { id, description } = CLIPLAB_PREVIEW_ANIMATIONS[index];
    act(() => button.click());
    expect(stage.getAttribute("data-animation")).toBe(id);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector('[role="status"]')?.textContent).toContain(description);
  }
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Coral Mint"]')!.click());
  expect(stage.getAttribute("data-palette")).toBe("coral-mint");
  expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBe(savedAppearance);
  act(() => [...host.querySelectorAll("button")].find(button => button.textContent === "Poke test")!.click());
  expect(stage.getAttribute("data-animation")).toBe("playful");
});

it("replaces stale chat breadcrumbs and previews four foreground actions", () => {
  render();
  expect(setBreadcrumbs).toHaveBeenLastCalledWith([{ label: "Settings", href: "/company/settings" }, { label: "Appearance" }]);
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Actions"] button')];
  expect(buttons.map(button => button.textContent)).toEqual(["Reading", "Typing", "Inspecting", "Coffee break"]);
  for (const [index, action] of ["reading", "typing", "inspecting", "coffee"].entries()) {
    act(() => buttons[index].click());
    expect(host.querySelector(`[data-size="112"] [data-character-action="${action}"][data-action-size="112"]`)).not.toBeNull();
    act(() => buttons[index].click());
    expect(host.querySelector("[data-character-action]")).toBeNull();
  }
});
