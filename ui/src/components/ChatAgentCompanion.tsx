import type { CharacterActionId } from "./AgentCharacterActionOverlay";
import { useEffect, useRef, useState } from "react";
import type { Agent } from "@paperclipai/shared";
import { AgentCharacter, type AgentCharacterProps } from "./AgentCharacter";
import { useAppearance } from "@/context/AppearanceContext";
import { uiText, useUiLocale } from "@/i18n/ui";
import { formatDurationMs } from "@/lib/utils";

export type CompanionState = "working" | "thinking" | "supervising" | "blocked" | "success" | "listening" | "idle";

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
  if (typing) return "listening";
  return "idle";
}

const characterStates: Record<CompanionState, NonNullable<AgentCharacterProps["state"]>> = {
  working: "working", thinking: "thinking", supervising: "working", blocked: "error",
  success: "success", listening: "listening", idle: "idle",
};

const stateLabels: Record<CompanionState, string> = {
  working: "Working", thinking: "Thinking…", supervising: "Supervising · {{count}} live",
  blocked: "Attention needed", success: "Delivered!", listening: "Listening…", idle: "Ready to help",
};

const pokeLabels: Record<CompanionState, string> = {
  working: "On it! One step at a time.",
  thinking: "Putting the pieces together.",
  supervising: "Keeping an eye on the team!",
  blocked: "Could use a hand over here.",
  success: "High five!",
  listening: "I’m all ears!",
  idle: "Hello! What’s next?",
};

export type CompanionHandoffs = {
  live: number;
  blocked: boolean;
  allDone: boolean;
  openWorkbench: () => void;
  setChatActive?: (active: boolean) => void;
};

export function companionActivityAction(kind?: string): CharacterActionId | null {
  if (/read|grep|glob|search|web|fetch|list|cat|view|inspect|\bls\b/i.test(kind ?? "")) return "reading";
  if (/reason|think/i.test(kind ?? "")) return null;
  return "typing";
}

export function ChatAgentCompanion({ agent, state, startedAt, live = 0, onOpenWorkbench, welcome, activityKind }: {
  agent?: Agent;
  state: CompanionState;
  startedAt?: number | null;
  live?: number;
  onOpenWorkbench?: () => void;
  welcome?: boolean;
  activityKind?: string;
}) {
  useUiLocale();
  const { preferences: { companionEasterEggs } } = useAppearance();
  const [now, setNow] = useState(Date.now);
  const [reaction, setReaction] = useState<{ text: string; id: number; animation: "playful" } | null>(null);
  const [quiet, setQuiet] = useState<"awake" | "coffee" | "sleepy">("awake");
  function wake() { setQuiet("awake"); }
  useEffect(() => {
    setQuiet("awake");
    setReaction(null);
    if (state !== "idle" || live > 0) return;
    const coffee = window.setTimeout(() => setQuiet("coffee"), 45000);
    const sleepy = window.setTimeout(() => setQuiet("sleepy"), 120000);
    return () => { window.clearTimeout(coffee); window.clearTimeout(sleepy); };
  }, [state, live]);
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
    : uiText(stateLabels[state], { count: live });
  const opensWorkbench = (state === "supervising" || state === "blocked") && Boolean(onOpenWorkbench);
  const activeReaction = companionEasterEggs ? reaction : null;
  function poke() {
    if (quiet !== "awake") wake();
    if (opensWorkbench) onOpenWorkbench?.();
    if (!companionEasterEggs) return;
    setReaction({ text: pokeLabels[state], id: ++reactionId.current, animation: "playful" });
    window.clearTimeout(reactionTimer.current);
    reactionTimer.current = window.setTimeout(() => setReaction(null), 2000);
  }
  const visualState = state === "working" && /reason|think/i.test(activityKind ?? "") ? "thinking" : state;
  const action: CharacterActionId | null = activeReaction ? null : state === "working" ? companionActivityAction(activityKind)
    : state === "supervising" || state === "idle" && live > 0 ? "inspecting"
    : state === "idle" && quiet === "coffee" ? "coffee" : null;
  const animation = activeReaction?.animation ?? (state === "idle" && quiet === "sleepy" ? "sleepy"
    : state === "blocked" ? "confused" : state === "success" ? "happy" : state === "supervising" ? "working" : visualState);
  const displayLabel = action === "reading" ? uiText("Reading…") : action === "typing" ? uiText("Typing…")
    : action === "inspecting" ? uiText("Inspecting · {{count}}", { count: live })
    : action === "coffee" ? uiText("Coffee break…") : state === "idle" && quiet === "sleepy" ? uiText("Dozing…") : label;
  return (
    <div className="chat-companion relative inline-flex shrink-0 items-center gap-1.5" data-state={visualState} data-welcome={welcome || undefined} data-perched={!welcome || undefined}>
      <button type="button" className="chat-companion-button relative inline-flex cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={welcome && state === "idle" ? uiText("Say hello to {{agentName}}", { agentName: agent?.name ?? uiText("your agent") }) : displayLabel}
        title={opensWorkbench ? uiText("Task handoffs") : displayLabel}
        
        onPointerEnter={wake}
        onClick={poke}>
        <span className="chat-companion-glow" aria-hidden />
        <span className="chat-companion-face" data-reaction={activeReaction?.animation}>
          <AgentCharacter agent={agent} size={welcome ? 112 : 48}
            action={action} state={characterStates[visualState]} animationOverride={animation} animationReplay={activeReaction?.id}
            trackingScope="page" />
        </span>
      </button>
      {!welcome && (opensWorkbench
        ? <button type="button" className="chat-companion-status rounded-full bg-muted px-2 py-0.5 text-xs hover:bg-accent" onClick={onOpenWorkbench}>{displayLabel}</button>
        : <span className="chat-companion-status rounded-full bg-muted px-2 py-0.5 text-xs">{displayLabel}</span>)}
      {activeReaction && <span role="status" className="chat-companion-speech rounded-lg border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm">{uiText(activeReaction.text)}</span>}
    </div>
  );
}
