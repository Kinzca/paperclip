export const APPEARANCE_PRESETS = {
  "desktop-minimal": {
    title: "Desktop Minimal",
    description: "A compact icon rail with room for conversations and focused work.",
    navigation: "rail",
    recommended: true,
  },
  "classic-studio": {
    title: "Classic Studio",
    description: "A wide sidebar with labeled navigation, projects, and agents.",
    navigation: "wide",
    recommended: false,
  },
} as const;

export const APPEARANCE_OPTIONS = {
  radiusScale: { rounded: "Soft corners", balanced: "Standard corners", compact: "Sharp corners" },
  density: { comfortable: "Comfortable", compact: "Compact" },
} as const;

export type AppearancePreferences = {
  preset: keyof typeof APPEARANCE_PRESETS;
  radiusScale: keyof typeof APPEARANCE_OPTIONS.radiusScale;
  density: keyof typeof APPEARANCE_OPTIONS.density;
  companionEasterEggs: boolean;
};

export const APPEARANCE_STORAGE_KEY = "paperclip.appearance";
export const DEFAULT_APPEARANCE: AppearancePreferences = {
  preset: "classic-studio",
  radiusScale: "rounded",
  density: "comfortable",
  companionEasterEggs: true,
};

function readOption<T extends string>(options: Record<T, unknown>, value: unknown, fallback: T): T {
  return typeof value === "string" && Object.hasOwn(options, value) ? value as T : fallback;
}

export function readAppearance(): AppearancePreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? "null");
    return {
      preset: readOption(APPEARANCE_PRESETS, saved?.preset, DEFAULT_APPEARANCE.preset),
      radiusScale: readOption(APPEARANCE_OPTIONS.radiusScale, saved?.radiusScale, DEFAULT_APPEARANCE.radiusScale),
      density: readOption(APPEARANCE_OPTIONS.density, saved?.density, DEFAULT_APPEARANCE.density),
      companionEasterEggs: typeof saved?.companionEasterEggs === "boolean" ? saved.companionEasterEggs : DEFAULT_APPEARANCE.companionEasterEggs,
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}
