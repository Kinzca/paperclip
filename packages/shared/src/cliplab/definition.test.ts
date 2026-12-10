import { expect, it } from "vitest";
import { characterDefinition, characterStill, CLIPLAB_NATIVE_STATES } from "./definition.js";
import { PAPERCLIP_CHARACTER } from "./character.js";
import { sampleDefinition } from "./model.js";
import { resolveAgentAppearance } from "../agent-appearance.js";

it("plays only each dedicated native expression and preserves the authentic source", () => {
  const before = structuredClone(PAPERCLIP_CHARACTER);
  const definition = characterDefinition(resolveAgentAppearance(null, "test"));
  expect(definition.expressions).toEqual(before.expressions);
  expect(CLIPLAB_NATIVE_STATES.map(item => item.id).sort()).toEqual(["idle", "listening", "thinking", "working", "happy", "confused", "sleepy", "playful", "loading"].sort());
  for (const { id } of CLIPLAB_NATIVE_STATES) {
    const animation = definition.animations.find(animation => animation.id === id)!;
    expect(animation.steps).toHaveLength(1);
    expect(animation.steps[0].expressionId).toBe(id);
  }
  for (const id of ["supervising", "modelSwitch", "dizzy", "wake"]) {
    expect(definition.expressions.some(item => item.id === id)).toBe(false);
    expect(definition.animations.some(item => item.id === id)).toBe(false);
  }
  expect(characterStill(definition, "working")).toEqual(sampleDefinition(before, "working", .6));
  expect(PAPERCLIP_CHARACTER).toEqual(before);
});
