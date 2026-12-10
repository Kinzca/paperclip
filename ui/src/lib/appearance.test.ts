// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { APPEARANCE_STORAGE_KEY, DEFAULT_APPEARANCE, readAppearance, resolveStudioAccent } from "./appearance";
afterEach(() => localStorage.clear());
it("migrates older preferences and rejects invalid skins and accents", () => {
  expect(readAppearance()).toEqual(DEFAULT_APPEARANCE);
  localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify({ preset: "classic-studio", themeSkin: "bad", accentMode: "bad" }));
  expect(readAppearance()).toEqual(DEFAULT_APPEARANCE);
});
it("round trips skins and accents", () => {
  const preferences = { ...DEFAULT_APPEARANCE, themeSkin: "warm", accentMode: "rose" };
  localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(preferences));
  expect(readAppearance()).toEqual(preferences);
});
it("resolves studio prefixes and deterministic curated fallbacks", () => {
  expect(resolveStudioAccent("studio", "AIG")).toBe("indigo");
  expect(resolveStudioAccent("studio", "KMS")).toBe("violet");
  expect(resolveStudioAccent("studio", "VOX")).toBe("emerald");
  expect(resolveStudioAccent("rose", "AIG")).toBe("rose");
  expect(resolveStudioAccent("studio")).toBe("indigo");
  expect(resolveStudioAccent("studio", "other")).toBe(resolveStudioAccent("studio", "OTHER"));
});
