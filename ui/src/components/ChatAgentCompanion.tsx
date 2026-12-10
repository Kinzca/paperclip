import type { CharacterActionId } from "@paperclipai/shared";
import { useEffect, useRef, useState } from "react";
import type { Agent } from "@paperclipai/shared";
import { AgentCharacter, type AgentCharacterProps } from "./AgentCharacter";
import { useAppearance } from "@/context/AppearanceContext";
import { uiText, useUiLocale } from "@/i18n/ui";
import { formatDurationMs } from "@/lib/utils";

export type CompanionState = "working" | "thinking" | "supervising" | "blocked" | "success" | "listening" | "idle" | "error";

export function resolveCompanionState({ running, queued, live, blocked, delivered, typing }: {
  running?: boolean;
  queued?: boolean;
  live?: number;
  blocked?: boolean;
  delivered?: boolean;
  typing?: boolean;
}): CompanionState {
  if (blocked) return "blocked";
  if (typing) return "listening";
  if (running) return "working";
  if (queued) return "thinking";
  if (live) return "supervising";
  if (delivered) return "success";
  return "idle";
}

const characterStates: Record<CompanionState, NonNullable<AgentCharacterProps["state"]>> = {
  working: "working", thinking: "thinking", supervising: "working", blocked: "error",
  success: "success", listening: "listening", idle: "idle", error: "error",
};

const stateLabels: Record<CompanionState, string> = {
  working: "Working", thinking: "Thinking…", supervising: "Supervising · {{count}} live",
  blocked: "Attention needed", success: "Delivered!", listening: "Listening…", idle: "Pet ready", error: "Needs approval",
};

const pokeLabels: Record<CompanionState, string> = {
  working: "On it! One step at a time.",
  thinking: "Putting the pieces together.",
  supervising: "Keeping an eye on the team!",
  blocked: "Could use a hand over here.",
  success: "High five!",
  listening: "I’m all ears!",
  idle: "Hello! What’s next?", error: "Could use a hand over here.",
};

export type CompanionHandoffs = {
  live: number;
  blocked: boolean;
  allDone: boolean;
  openWorkbench: () => void;
  setChatActive?: (active: boolean) => void;
};

export function companionActivityAction(kind?: string, thinking = false): CharacterActionId {
  if (/dispatch|handoff|delegate|assign|issue|plan|create_task|subtask/i.test(kind ?? "")) return "dispatching";
  if (/debug|fix|test|vitest|lint|typecheck|build|compile|cargo|error|retry|diagnose|troubleshoot/i.test(kind ?? "")) return "debugging";
  if (/read|grep|glob|search|web|fetch|list|cat|\bls\b|view|inspect|explore/i.test(kind ?? "")) return "reading";
  if (/edit|write|patch|bash|shell|command|exec|run|code|apply/i.test(kind ?? "")) return "typing";
  if (/reason|think/i.test(kind ?? "")) return "brainstorming";
  return thinking ? "brainstorming" : "typing";
}

export function ChatAgentCompanion({ agent, state, startedAt, live = 0, onOpenWorkbench, welcome, activityKind, typing = false, companionHandoffs }: {
  agent?: Agent;
  state: CompanionState;
  startedAt?: number | null;
  live?: number;
  onOpenWorkbench?: () => void;
  welcome?: boolean;
  activityKind?: string;
  typing?: boolean;
  companionHandoffs?: CompanionHandoffs;
}) {
  useUiLocale();
  const { preferences: { companionEasterEggs } } = useAppearance();
  const [now, setNow] = useState(Date.now);
  const [reaction, setReaction] = useState<{ text: string; id: number; animation: "playful" | "happy" } | null>(null);
  const [quiet, setQuiet] = useState<"awake" | "coffee" | "headphones" | "sleepy">("awake");
  const liveCount = companionHandoffs?.live ?? live;
  const [celebrating, setCelebrating] = useState(false);
  const previousDone = useRef(companionHandoffs?.allDone);
  useEffect(() => {
    const done = companionHandoffs?.allDone;
    if (done && previousDone.current === false) setCelebrating(true);
    previousDone.current = done;
  }, [companionHandoffs?.allDone]);
  useEffect(() => {
    if (!celebrating) return;
    const timer = window.setTimeout(() => setCelebrating(false), 3000);
    return () => window.clearTimeout(timer);
  }, [celebrating]);
  useEffect(() => {
    setQuiet("awake");
    if (state !== "idle" || liveCount > 0 || typing) return;
    const coffee = window.setTimeout(() => setQuiet("coffee"), 45000);
    const headphones = window.setTimeout(() => setQuiet("headphones"), 95000);
    const sleepy = window.setTimeout(() => setQuiet("sleepy"), 150000);
    return () => { window.clearTimeout(coffee); window.clearTimeout(headphones); window.clearTimeout(sleepy); };
  }, [state, liveCount, typing]);
  const reactionId = useRef(0);
  const reactionTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(reactionTimer.current), []);
  useEffect(() => {
    if (state !== "working" || !startedAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [state, startedAt]);
  useEffect(() => {
    if (companionEasterEggs) return;
    window.clearTimeout(reactionTimer.current);
    setReaction(null);
  }, [companionEasterEggs]);

  const label = state === "working" && startedAt
    ? uiText("Working · {{elapsed}}", { elapsed: formatDurationMs(now - startedAt) })
    : uiText(stateLabels[state], { count: liveCount });
  const openWorkbench = companionHandoffs?.openWorkbench ?? onOpenWorkbench;
  const opensWorkbench = (state === "supervising" || state === "blocked" || state === "error" || companionHandoffs?.blocked) && Boolean(openWorkbench);
  const activeReaction = companionEasterEggs ? reaction : null;
  function poke() {
    if (opensWorkbench) openWorkbench?.();
    if (!companionEasterEggs) return;
    setReaction({ text: pokeLabels[state], id: ++reactionId.current, animation: expression === "happy" && reaction?.animation === "playful" ? "happy" : "playful" });
    window.clearTimeout(reactionTimer.current);
    reactionTimer.current = window.setTimeout(() => setReaction(null), 1600);
  }
  const visualState = state === "working" && /reason|think/i.test(activityKind ?? "") ? "thinking" : state;
  const blocked = state === "blocked" || state === "error" || companionHandoffs?.blocked;
  const active = state === "working" || state === "thinking";
  const action: CharacterActionId | null = blocked ? "awaiting_boss"
    : state === "success" || celebrating ? "celebrating"
    : active ? companionActivityAction(activityKind, state === "thinking")
    : liveCount > 0 || state === "supervising" ? "inspecting"
    : typing || state === "listening" ? null
    : quiet === "coffee" ? "coffee" : quiet === "headphones" ? "headphones" : null;
  const expression = typing || state === "listening" ? "listening" : blocked ? "confused"
    : action === "celebrating" || action === "headphones" ? "happy"
    : action === "brainstorming" ? "thinking" : active || action === "inspecting" ? "working"
    : quiet === "sleepy" ? "sleepy" : "idle";
  const animation = activeReaction?.animation ?? expression;
  const actionLabels: Record<CharacterActionId, string> = {
    reading: "Reading…", typing: "Typing…", inspecting: "Inspecting · {{count}}", coffee: "Coffee break…",
    dispatching: "Dispatching…", debugging: "Debugging…", awaiting_boss: "Needs approval",
    celebrating: "Delivered!", brainstorming: "Brainstorming…", headphones: "Vibing…",
  };
  const displayLabel = action ? uiText(actionLabels[action], { count: liveCount })
    : expression === "sleepy" ? uiText("Dozing…") : label;
  return (
    <div className="chat-companion relative inline-flex shrink-0 items-center gap-1.5" data-state={visualState} data-welcome={welcome || undefined} data-perched={!welcome || undefined}>
      <button type="button" className="chat-companion-button relative inline-flex cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={welcome && state === "idle" ? uiText("Say hello to {{agentName}}", { agentName: agent?.name ?? uiText("your agent") }) : displayLabel}
        title={opensWorkbench ? uiText("Task handoffs") : displayLabel}
        
        onClick={poke}>
        <span className="chat-companion-glow" aria-hidden />
        <span className="chat-companion-face" data-reaction={activeReaction?.animation}>
          <AgentCharacter agent={agent} size={welcome ? 112 : 48}
            action={action} state={characterStates[visualState]} animationOverride={animation} animationReplay={activeReaction?.id}
            trackingScope="page" />
        </span>
      </button>
      {!welcome && (opensWorkbench
        ? <button type="button" className="chat-companion-status rounded-full bg-muted px-2 py-0.5 text-xs hover:bg-accent" onClick={openWorkbench}>{displayLabel}</button>
        : <span className="chat-companion-status rounded-full bg-muted px-2 py-0.5 text-xs">{displayLabel}</span>)}
      {activeReaction && <span role="status" className="chat-companion-speech rounded-lg border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm">{uiText(activeReaction.text)}</span>}
    </div>
  );
}
