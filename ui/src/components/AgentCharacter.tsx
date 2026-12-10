import { AgentCharacterActionOverlay, type CharacterActionId } from "./AgentCharacterActionOverlay";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { resolveAgentAppearance, type CharacterState } from "@paperclipai/shared";
import { cn } from "@/lib/utils";
import { characterSlot } from "@/lib/agent-character-slot";
import { AgentAvatar, avatarSizeClasses, type AgentAvatarProps } from "./AgentAvatar";
import type { createCharacter } from "@paperclipai/shared/cliplab/runtime";

type Player = ReturnType<typeof createCharacter>;
export interface AgentCharacterProps extends Omit<AgentAvatarProps, "pose" | "size"> {
  size?: AgentAvatarProps["size"] | 44 | 112;
  state?: CharacterState | "error";
  action?: CharacterActionId | null;
  animationOverride?: string | null;
  animationReplay?: number;
  motion?: "auto" | "still";
  trackingRegion?: RefObject<HTMLElement | null>;
  trackingScope?: "region" | "page";
  followCursor?: boolean;
  followRotation?: boolean;
}
export function AgentCharacter({ agent, appearance, size = 256, state = "idle", muted = false, motion = "auto", action, animationOverride, animationReplay, trackingRegion, trackingScope = "region", followCursor = true, followRotation = true, className, label, name }: AgentCharacterProps) {
  const pose = action && !animationOverride ? action === "coffee" ? "idle" : "working" : state === "error" ? "confused" : state;
  const identity = useMemo(() => resolveAgentAppearance(appearance ?? agent?.appearance, agent?.id), [appearance, agent?.appearance, agent?.id]);
  const root = useRef<HTMLSpanElement>(null), host = useRef<HTMLSpanElement>(null), player = useRef<Player | null>(null);
  const slotId = useRef(Symbol("agent-character"));
  const owner = useSyncExternalStore(characterSlot.subscribe, characterSlot.getSnapshot, () => null);
  const [visible, setVisible] = useState(false), [reduced, setReduced] = useState(true), [failed, setFailed] = useState(false), [ready, setReady] = useState(false);
  const active = !identity.customAvatarAssetId && visible && !reduced && !failed && motion === "auto" && state !== "rest";
  useEffect(() => {
    if (typeof matchMedia !== "function" || typeof IntersectionObserver !== "function") return;
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => setReduced(media.matches); change(); media.addEventListener("change", change);
    const observer = new IntersectionObserver(entries => setVisible(entries[0]?.isIntersecting ?? false));
    if (root.current) observer.observe(root.current);
    return () => { observer.disconnect(); media.removeEventListener("change", change); };
  }, []);
  useEffect(() => {
    if (active && owner === null) characterSlot.acquire(slotId.current);
    if (!active) characterSlot.release(slotId.current);
  }, [active, owner]);
  useEffect(() => () => characterSlot.release(slotId.current), []);
  useEffect(() => {
    if (!active || owner !== slotId.current) return;
    let disposed = false;
    setReady(false);
    void Promise.all([import("@paperclipai/shared/cliplab/runtime"), import("@paperclipai/shared/cliplab/definition")]).then(([runtime, library]) => {
      if (disposed || !host.current) return;
      player.current = runtime.createCharacter(host.current, library.characterDefinition(identity, muted), {
        animation: animationOverride ? library.liveAnimationId(animationOverride) : library.animationId(pose), trackingRegion: trackingRegion?.current ?? root.current ?? undefined,
        followCursor, followRotation, trackingScope, displaySize: size, onError: () => setFailed(true),
      });
      setReady(true);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; player.current?.destroy(); player.current = null; setReady(false); };
  }, [active, owner, trackingRegion, trackingScope, size, followCursor, followRotation]);
  useEffect(() => {
    if (!player.current) return;
    void import("@paperclipai/shared/cliplab/definition").then(library => {
      player.current?.setDefinition(library.characterDefinition(identity, muted));
    });
  }, [identity, muted, ready]);
  useEffect(() => {
    if (!player.current) return;
    void import("@paperclipai/shared/cliplab/definition").then(library => {
      player.current?.setAnimation(animationOverride ? library.liveAnimationId(animationOverride) : library.animationId(pose), animationReplay !== undefined);
    });
  }, [pose, ready, animationOverride, animationReplay]);
  return <span ref={root} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}
    className={cn("relative inline-block shrink-0", size === 112 ? "size-28" : size === 44 ? "size-11" : avatarSizeClasses[size], className)}>
    <AgentAvatar agent={agent} appearance={identity} size={size === 512 ? 512 : 256} name={name} pose={pose} muted={muted} className={cn("size-full", ready && !identity.customAvatarAssetId && "invisible")} />
    <span ref={host} className="absolute inset-0" />
    {!identity.customAvatarAssetId && <AgentCharacterActionOverlay action={action} paletteId={muted ? "muted-dream" : identity.paletteId} size={size} />}
  </span>;
}
