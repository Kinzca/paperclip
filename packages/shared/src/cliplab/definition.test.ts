import { expect, it } from "vitest";
import { characterDefinition, CLIPLAB_PREVIEW_ANIMATIONS, liveAnimationId } from "./definition.js";
import { PAPERCLIP_CHARACTER } from "./character.js";
import { resolveAgentAppearance } from "../agent-appearance.js";

it("preserves source expressions and animations and adds playable native live expressions", () => {
  const before = structuredClone(PAPERCLIP_CHARACTER);
  const definition = characterDefinition(resolveAgentAppearance(null, "test"));
  for (const expression of before.expressions) expect(definition.expressions).toContainEqual(expression);
  for (const animation of before.animations) expect(definition.animations).toContainEqual(animation.id === "happy" ? { ...animation, loop: false } : animation);
  expect(CLIPLAB_PREVIEW_ANIMATIONS.map(({ id }) => id)).toEqual([
    "idle", "sleepy", "wake", "listening", "thinking", "working", "supervising", "loading",
    "confused", "happy", "playful", "modelSwitch", "dizzy",
  ]);
  for (const { id, label, description } of CLIPLAB_PREVIEW_ANIMATIONS) {
    expect(label).toBeTruthy();
    expect(description).toBeTruthy();
    const animation = definition.animations.find(animation => animation.id === liveAnimationId(id));
    expect(animation, id).toBeDefined();
    for (const step of animation!.steps) expect(definition.expressions.some(expression => expression.id === step.expressionId)).toBe(true);
  }
  expect(PAPERCLIP_CHARACTER).toEqual(before);
});
