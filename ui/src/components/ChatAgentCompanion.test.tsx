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
  AgentCharacter: ({ state, size, animationOverride, action }: { state: string; size: number; animationOverride: string; action?: string }) => <span data-character={state} data-size={size} data-animation={animationOverride} data-action={action} />,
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
  [{ running: true, typing: true }, "listening", "listening"],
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
  expect(container.textContent).toContain("Typing…");
  await act(async () => vi.advanceTimersByTime(1000));
  expect(container.textContent).toContain("Typing…");
  await render({ state: "idle", welcome: true });
  expect(container.querySelector('[data-size="112"]')).not.toBeNull();
  await click();
  expect(container.textContent).toContain("Hello! What’s next?");
});

it("opens the workbench and shows and dismisses the five-poke reaction", async () => {
  const onOpenWorkbench = vi.fn();
  await render({ state: "supervising", live: 2, onOpenWorkbench });
  expect(container.textContent).toContain("Inspecting · 2");
  await click();
  expect(onOpenWorkbench).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Keeping an eye on the team!");
  await click(4);
  expect(container.querySelector('[data-animation="playful"]')).not.toBeNull();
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

it.each([ ["working", "working"], ["thinking", "thinking"], ["supervising", "working"], ["blocked", "confused"], ["success", "happy"], ["listening", "listening"] ] as const)("uses native %s expression %s", async (state, animation) => {
  await render({ state });
  expect(container.querySelector(`[data-animation="${animation}"]`)).not.toBeNull();
  expect(container.querySelector(".chat-companion-ring, .chat-companion-badge")).toBeNull();
});
it("takes a coffee break, dozes, and clears actions when typing starts", async () => {
  await render({ state: "idle" });
  await act(async () => vi.advanceTimersByTime(45001));
  expect(container.querySelector('[data-action="coffee"]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(105000));
  expect(container.querySelector('[data-animation="sleepy"]')).not.toBeNull();
  expect(container.querySelector('[data-action]')).toBeNull();
  await render({ state: "listening" });
  expect(container.querySelector('[data-animation="listening"]')).not.toBeNull();
  await click(5);
  expect(container.querySelector('[data-animation="playful"]')).not.toBeNull();
});

it.each(["done", "cancelled"] as const)("does not show attention for terminal %s handoffs", async status => {
  const task = { status, proxyAttention: { handlingState: "escalated_to_board" } } as ChatHandoffTaskSummary;
  const state = resolveCompanionState({ blocked: handoffIsBlocked(task) });
  await render({ state });
  expect(container.querySelector('[data-animation="confused"]')).toBeNull();
  expect(container.textContent).not.toContain("Attention needed");
});

it.each([
  ["working", "Read", "reading"], ["working", "grep", "reading"],
  ["working", "exec_command", "typing"], ["working", undefined, "typing"],
  ["supervising", undefined, "inspecting"], ["blocked", "Read", "awaiting_boss"],
  ["success", "Edit", "celebrating"], ["listening", "Read", "inspecting"], ["thinking", undefined, "brainstorming"], ["thinking", "unknown", "brainstorming"], ["working", "thinking", "brainstorming"],
] as const)("binds %s activity %s to %s", async (state, activityKind, action) => {
  await render({ state, activityKind, live: 2 });
  const character = container.querySelector('[data-size="48"]')!;
  expect(character.getAttribute("data-action")).toBe(action);
  expect(container.querySelector("svg[data-character-action], .pet-action")).toBeNull();
});

it("switches props when work is blocked or delivered", async () => {
  await render({ state: "working", activityKind: "Read" });
  expect(container.querySelector('[data-action="reading"]')).not.toBeNull();
  await render({ state: "blocked" });
  expect(container.querySelector('[data-action="awaiting_boss"]')).not.toBeNull();
  expect(container.querySelector('[data-animation="confused"]')).not.toBeNull();
  await render({ state: "success" });
  expect(container.querySelector('[data-action="celebrating"]')).not.toBeNull();
  expect(container.querySelector('[data-animation="happy"]')).not.toBeNull();
});

it.each([
  ["dispatch issue", "dispatching"], ["vitest", "debugging"], ["Read", "reading"],
  ["apply_patch", "typing"], ["reasoning", "brainstorming"],
] as const)("maps %s while keeping the action during a poke", async (activityKind, action) => {
  await render({ state: "working", activityKind });
  const face = container.querySelector('[data-size="48"]')!;
  const expression = face.getAttribute("data-animation");
  expect(face.getAttribute("data-action")).toBe(action);
  await click();
  expect(face.getAttribute("data-action")).toBe(action);
  expect(face.getAttribute("data-animation")).toBe("playful");
  await act(async () => vi.advanceTimersByTime(1601));
  expect(face.getAttribute("data-action")).toBe(action);
  expect(face.getAttribute("data-animation")).toBe(expression);
});
it("plays both idle break actions before dozing", async () => {
  await render({ state: "idle" });
  await act(async () => vi.advanceTimersByTime(45000));
  expect(container.querySelector('[data-action="coffee"][data-animation="idle"]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(50000));
  expect(container.querySelector('[data-action="headphones"][data-animation="happy"]')).not.toBeNull();
  await click();
  expect(container.querySelector('[data-action="headphones"][data-animation="playful"]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(55000));
  expect(container.querySelector('[data-animation="sleepy"]')).not.toBeNull();
});
it("celebrates a completed handoff briefly and listens while inspecting background work", async () => {
  const handoffs = { live: 1, blocked: false, allDone: false, openWorkbench: vi.fn() };
  await render({ state: "idle", typing: true, companionHandoffs: handoffs });
  expect(container.querySelector('[data-action="inspecting"][data-animation="listening"]')).not.toBeNull();
  await render({ state: "idle", companionHandoffs: { ...handoffs, live: 0, allDone: true } });
  expect(container.querySelector('[data-action="celebrating"][data-animation="happy"]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(3001));
  expect(container.querySelector('[data-action]')).toBeNull();
});

it("restores the latest workflow face after a poke and handles errors as approval", async () => {
  await render({ state: "working", activityKind: "Read" });
  await click();
  await render({ state: "error" });
  expect(container.querySelector('[data-action="awaiting_boss"][data-animation="playful"]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(1601));
  expect(container.querySelector('[data-action="awaiting_boss"][data-animation="confused"]')).not.toBeNull();
});
