import type { AgentAppearance, CharacterPaletteId, CharacterState } from "../agent-appearance.js";
import { definitionOf, sampleDefinition, type Definition, type Sample } from "./model.js";
import { CAP_V1_COLORS } from "./palette-tokens.js";
import { PAPERCLIP_CHARACTER } from "./character.js";

/**
 * One character, every palette: the studio export's body, expressions and
 * animations, recoloured with the agent's palette (or the presentation-only
 * gray). Body and eye following are on for live placements; static
 * portraits override them per render.
 */
function portraitDefinition(appearance: AgentAppearance, muted = false): Definition {
  const colors = CAP_V1_COLORS[(muted ? "muted-dream" : appearance.paletteId) as CharacterPaletteId];
  const character = { ...PAPERCLIP_CHARACTER.character, id: "paperclip-cap-v1", name: "Agent", color: colors.a, color2: colors.b, followCursor: true, followRotation: true };
  const definition = definitionOf({ version: 1, name: "Paperclip", characters: [character], expressions: PAPERCLIP_CHARACTER.expressions, animations: PAPERCLIP_CHARACTER.animations }, character);
  return definition;
}
/** Live playback uses dedicated expressions; the source animations and stills remain intact. */
export function characterDefinition(appearance: AgentAppearance, muted = false): Definition {
  const definition = portraitDefinition(appearance, muted);
  definition.animations = definition.animations.map(animation => {
    const expression = definition.expressions.find(item => item.id === animation.id);
    return expression ? { ...animation, loop: animation.id !== "happy", steps: [{ id: `${animation.id}-native`, expressionId: expression.id, duration: expression.beats.reduce((sum, beat) => sum + beat.duration, 0) }] } : animation;
  });
  return definition;
}
export function animationId(state: CharacterState) { return state === "success" ? "happy" : state === "rest" ? "idle" : state; }
/** A fixed sample per state for still portraits; rest is the idle expression's first beat, held. */
export function characterStill(definition: Definition, state: CharacterState): Sample {
  if (state === "rest") {
    const idle = definition.expressions.find((e) => e.id === "idle") ?? definition.expressions[0]!;
    return { pose: { ...idle.beats[0]!.pose }, blink: 0, bob: 0, breathe: 0, expressionId: idle.id, beatIndex: 0, stepIndex: 0, faceLayers: undefined };
  }
  return sampleDefinition({ ...definition, animations: PAPERCLIP_CHARACTER.animations }, animationId(state), 0.6);
}

export const CLIPLAB_NATIVE_STATES = [
  { id: "idle", label: "Idle", description: "Waiting for your next message." },
  { id: "listening", label: "Listening", description: "Paying attention while you type." },
  { id: "thinking", label: "Thinking", description: "Considering what to do next." },
  { id: "working", label: "Working", description: "Focused on the current task." },
  { id: "happy", label: "Happy", description: "Celebrating completed work." },
  { id: "confused", label: "Confused", description: "Looking for help with a blocker." },
  { id: "sleepy", label: "Dozing", description: "Nodding off after a quiet moment." },
  { id: "playful", label: "Playful", description: "Sticking out its tongue after a poke." },
  { id: "loading", label: "Loading", description: "Spinning while content loads." },
] as const;

export const CLIPLAB_PREVIEW_ANIMATIONS = CLIPLAB_NATIVE_STATES;

export type LiveCharacterAnimationId = typeof CLIPLAB_PREVIEW_ANIMATIONS[number]["id"];
export function liveAnimationId(id: string): string { return id === "success" ? "happy" : id === "rest" ? "idle" : id; }

export { CHARACTER_ACTIONS, type CharacterActionId } from "./action-props-3d.js";
