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

export function ChatAgentCompanion({ agent, state, startedAt, live = 0, onOpenWorkbench, welcome, modelSwitchNonce }: {
  agent?: Agent;
  state: CompanionState;
  startedAt?: number | null;
  live?: number;
  onOpenWorkbench?: () => void;
  welcome?: boolean;
  modelSwitchNonce?: number;
}) {
  useUiLocale();
  const { preferences: { companionEasterEggs } } = useAppearance();
  const [now, setNow] = useState(Date.now);
  const [reaction, setReaction] = useState<{ text: string; id: number; animation: "dizzy" | "playful" | "modelSwitch" } | null>(null);
  const [sleepy, setSleepy] = useState(false);
  const [waking, setWaking] = useState(false);
  const [awakeListening, setAwakeListening] = useState(false);
  const wakeTimer = useRef<number | undefined>(undefined);
  const wasSleepy = useRef(false);
  function wake() {
    if (!wasSleepy.current) return;
    wasSleepy.current = false;
    setSleepy(false);
    setWaking(true);
    setAwakeListening(true);
    window.clearTimeout(wakeTimer.current);
    wakeTimer.current = window.setTimeout(() => setWaking(false), 1200);
  }
  useEffect(() => {
    if (state !== "idle") { wake(); setSleepy(false); setAwakeListening(false); return; }
    const timer = window.setTimeout(() => { setSleepy(true); wasSleepy.current = true; setAwakeListening(false); }, 45000);
    return () => window.clearTimeout(timer);
  }, [state, awakeListening]);
  useEffect(() => () => window.clearTimeout(wakeTimer.current), []);
  const pokes = useRef<number[]>([]);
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
    pokes.current = [];
    setReaction(null);
  }, [companionEasterEggs]);

  const previousModelSwitch = useRef(modelSwitchNonce);
  useEffect(() => {
    if (previousModelSwitch.current === modelSwitchNonce) return;
    previousModelSwitch.current = modelSwitchNonce;
    if (!companionEasterEggs) return;
    setReaction({ text: "Switched model!", id: ++reactionId.current, animation: "modelSwitch" });
    window.clearTimeout(reactionTimer.current);
    reactionTimer.current = window.setTimeout(() => setReaction(null), 1400);
  }, [modelSwitchNonce, companionEasterEggs]);

  const label = state === "working" && startedAt
    ? uiText("Working · {{elapsed}}", { elapsed: formatDurationMs(now - startedAt) })
    : uiText(stateLabels[state], { count: live });
  const opensWorkbench = (state === "supervising" || state === "blocked") && Boolean(onOpenWorkbench);
  const activeReaction = companionEasterEggs ? reaction : null;
  function poke() {
    if (wasSleepy.current) { wake(); return; }
    if (opensWorkbench) onOpenWorkbench?.();
    if (!companionEasterEggs) return;
    const at = Date.now();
    pokes.current = [...pokes.current.filter(time => at - time <= 2500), at];
    const dizzy = pokes.current.length >= 5;
    if (dizzy) pokes.current = [];
    setReaction({ text: dizzy ? "Whoa, getting dizzy!" : pokeLabels[state], id: ++reactionId.current, animation: dizzy ? "dizzy" : "playful" });
    window.clearTimeout(reactionTimer.current);
    reactionTimer.current = window.setTimeout(() => setReaction(null), dizzy ? 2400 : 2000);
  }
  const visualState = state === "idle" && awakeListening ? "listening" : state;
  const animation = activeReaction ? activeReaction.animation
    : waking ? "wake" : sleepy && state === "idle" ? "sleepy"
    : visualState === "blocked" ? "confused" : visualState === "success" ? "happy" : visualState;
  const displayLabel = sleepy && state === "idle" ? uiText("Dozing…") : waking || awakeListening && state === "idle" ? uiText("Listening…") : label;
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
            state={characterStates[visualState]} animationOverride={animation} animationReplay={activeReaction?.id}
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
