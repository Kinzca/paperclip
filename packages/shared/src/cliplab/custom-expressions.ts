import { BASE_POSE, type Expression, type Animation, type Pose } from "./model.js";

const beat = (id: string, duration: number, pose: Partial<Pose>) => ({ id, name: id, duration, pose: { ...BASE_POSE, ...pose } });
/** Live-only additions; the exported cap-v1 source and portrait poses stay frozen. */
export const CUSTOM_EXPRESSIONS: Expression[] = [
  { id: "supervising", name: "Supervising", description: "Confidently scanning the team’s work.", beats: [
    beat("scan-left", 1.2, { brows: "raised", eye: "soft", gazeX: -.5, rotationY: -6 }),
    beat("scan-right", 1.2, { brows: "raised", eye: "soft", gazeX: .5, rotationY: 6 }),
    beat("scan-nod", .8, { brows: "raised", rotationX: 5, prop: "sparkle", propSize: .6, propCount: 1 }),
  ] },
  { id: "modelSwitch", name: "Model switch", description: "A quick head turn, wink, and sparkle.", beats: [
    beat("switch-turn", .3, { rotationY: -15, rotationZ: -9, brows: "raised" }),
    beat("switch-wink", .5, { rotationY: 10, rotationZ: 9, eye: "wink", mouth: "smile", prop: "sparkle", propCount: 2 }),
    beat("switch-settle", .4, { rotationZ: 2, mouth: "smile" }),
  ] },
  { id: "dizzy", name: "Dizzy", description: "A playful wobble after too many pokes.", beats: [
    beat("wobble-left", .6, { rotationZ: -22, leftScale: .5, rightScale: 1.3, mouth: "wave", prop: "question" }),
    beat("wobble-right", .6, { rotationZ: 22, leftScale: 1.3, rightScale: .5, mouth: "wave", prop: "question" }),
    beat("wobble-again", .6, { rotationZ: -16, leftScale: .6, rightScale: 1.2, mouth: "wave", prop: "question" }),
    beat("wobble-settle", .6, { rotationZ: 10, leftScale: 1.2, rightScale: .7, mouth: "wave", prop: "question" }),
  ] },
];
export const CUSTOM_ANIMATIONS: Animation[] = CUSTOM_EXPRESSIONS.map(expression => ({
  id: expression.id, name: expression.name, loop: expression.id === "supervising",
  steps: [{ id: `${expression.id}-step`, expressionId: expression.id, duration: expression.beats.reduce((sum, beat) => sum + beat.duration, 0) }],
}));
