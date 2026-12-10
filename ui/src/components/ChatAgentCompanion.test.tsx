// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppearanceProvider } from "@/context/AppearanceContext";
import { APPEARANCE_STORAGE_KEY } from "@/lib/appearance";
import { ChatAgentCompanion, resolveCompanionState } from "./ChatAgentCompanion";

vi.mock("./AgentCharacter", () => ({
  AgentCharacter: ({ state, size }: { state: string; size: number }) => <span data-character={state} data-size={size} />,
}));

let container: HTMLDivElement;
let root: Root;
async function render(props: ComponentProps<typeof ChatAgentCompanion>) {
  await act(async () => root.render(<AppearanceProvider><ChatAgentCompanion {...props} /></AppearanceProvider>));
}
async function click(times = 1) {
  for (let i = 0; i < times; i++) await act(async () => container.querySelector("button")!.click());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.removeItem(APPEARANCE_STORAGE_KEY);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  [{ running: true, typing: true }, "working", "working"],
  [{ queued: true, live: 2 }, "thinking", "thinking"],
  [{ live: 2 }, "supervising", "working"],
  [{ blocked: true, running: true }, "blocked", "error"],
  [{ delivered: true }, "success", "success"],
  [{ typing: true }, "listening", "listening"],
  [{}, "idle", "idle"],
] as const)("maps %o to %s and the corresponding character state", async (input, state, character) => {
  expect(resolveCompanionState(input)).toBe(state);
  await render({ state });
  expect(container.querySelector(`[data-state="${state}"] [data-character="${character}"][data-size="44"]`)).not.toBeNull();
});

it("updates the working timer and keeps the 112-pixel welcome character interactive", async () => {
  await render({ state: "working", startedAt: Date.now() - 84_000 });
  expect(container.textContent).toContain("Working · 1m 24s");
  await act(async () => vi.advanceTimersByTime(1000));
  expect(container.textContent).toContain("Working · 1m 25s");
  await render({ state: "idle", welcome: true });
  expect(container.querySelector('[data-size="112"]')).not.toBeNull();
  await click();
  expect(container.textContent).toContain("Hello! What’s next?");
});

it("opens the workbench and shows and dismisses the five-poke reaction", async () => {
  const onOpenWorkbench = vi.fn();
  await render({ state: "supervising", live: 2, onOpenWorkbench });
  expect(container.textContent).toContain("Supervising · 2 live");
  await click();
  expect(onOpenWorkbench).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Keeping an eye on the team!");
  await click(4);
  expect(container.textContent).toContain("Whoa, getting dizzy!");
  await act(async () => vi.advanceTimersByTime(2200));
  expect(container.querySelector('[role="status"]')).toBeNull();
});

it.each(["supervising", "blocked"] as const)("keeps the %s shortcut with Easter eggs off", async (state) => {
  localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify({ companionEasterEggs: false }));
  const onOpenWorkbench = vi.fn();
  await render({ state, live: 1, onOpenWorkbench });
  await click(5);
  expect(onOpenWorkbench).toHaveBeenCalledTimes(5);
  expect(container.querySelector('[role="status"], [data-dizzy]')).toBeNull();
});
