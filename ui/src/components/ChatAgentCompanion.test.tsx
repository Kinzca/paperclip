// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppearanceProvider } from "@/context/AppearanceContext";
import { APPEARANCE_STORAGE_KEY } from "@/lib/appearance";
import { handoffIsBlocked } from "@/lib/chatHandoffs";
import type { ChatHandoffTaskSummary } from "@paperclipai/shared";
import { ChatAgentCompanion, resolveCompanionState } from "./ChatAgentCompanion";

vi.mock("./AgentCharacter", () => ({
  AgentCharacter: ({ state, size, animationOverride }: { state: string; size: number; animationOverride: string }) => <span data-character={state} data-size={size} data-animation={animationOverride} />,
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
  expect(container.querySelector(`[data-state="${state}"] [data-character="${character}"][data-size="48"]`)).not.toBeNull();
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
  await act(async () => vi.advanceTimersByTime(2400));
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

it.each([ ["working", "working"], ["thinking", "thinking"], ["supervising", "supervising"], ["blocked", "confused"], ["success", "happy"], ["listening", "listening"] ] as const)("uses native %s expression %s", async (state, animation) => {
  await render({ state });
  expect(container.querySelector(`[data-animation="${animation}"]`)).not.toBeNull();
  expect(container.querySelector(".chat-companion-ring, .chat-companion-badge")).toBeNull();
});
it("dozes, wakes, listens, plays and gets dizzy natively", async () => {
  await render({ state: "idle" });
  await act(async () => vi.advanceTimersByTime(45001));
  expect(container.querySelector('[data-animation="sleepy"]')).not.toBeNull();
  await click();
  expect(container.querySelector('[data-animation="wake"]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(1200));
  expect(container.querySelector('[data-animation="listening"]')).not.toBeNull();
  await click();
  expect(container.querySelector('[data-animation="playful"]')).not.toBeNull();
  await click(4);
  expect(container.querySelector('[data-animation="dizzy"]')).not.toBeNull();
});

it.each(["done", "cancelled"] as const)("does not show attention for terminal %s handoffs", async status => {
  const task = { status, proxyAttention: { handlingState: "escalated_to_board" } } as ChatHandoffTaskSummary;
  const state = resolveCompanionState({ blocked: handoffIsBlocked(task) });
  await render({ state });
  expect(container.querySelector('[data-animation="confused"]')).toBeNull();
  expect(container.textContent).not.toContain("Attention needed");
});

it("perches the 48px companion and reacts only after a model switch", async () => {
  await render({ state: "idle", modelSwitchNonce: 0 });
  expect(container.querySelector('[data-perched] [data-size="48"][data-animation="idle"]')).not.toBeNull();
  expect(container.querySelector('[role="status"]')).toBeNull();
  await render({ state: "idle", modelSwitchNonce: 1 });
  expect(container.querySelector('[data-animation="modelSwitch"]')).not.toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Switched model!");
  await act(async () => vi.advanceTimersByTime(1400));
  expect(container.querySelector('[data-animation="idle"]')).not.toBeNull();
});

it("suppresses model-switch reactions when Easter eggs are off", async () => {
  localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify({ companionEasterEggs: false }));
  await render({ state: "idle", modelSwitchNonce: 0 });
  await render({ state: "idle", modelSwitchNonce: 1 });
  expect(container.querySelector('[data-animation="idle"]')).not.toBeNull();
  expect(container.querySelector('[role="status"]')).toBeNull();
});
