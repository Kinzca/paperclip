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
  themeSkin: { graphite: "Graphite Precision", midnight: "Midnight Glass", warm: "Warm Studio" },
  accentMode: { studio: "Follow studio", indigo: "Indigo", emerald: "Emerald", violet: "Violet", amber: "Amber", rose: "Rose" },
  radiusScale: { rounded: "Soft corners", balanced: "Standard corners", compact: "Sharp corners" },
  density: { comfortable: "Comfortable", compact: "Compact" },
} as const;

export type AppearancePreferences = {
  preset: keyof typeof APPEARANCE_PRESETS;
  radiusScale: keyof typeof APPEARANCE_OPTIONS.radiusScale;
  density: keyof typeof APPEARANCE_OPTIONS.density;
  themeSkin: keyof typeof APPEARANCE_OPTIONS.themeSkin;
  accentMode: keyof typeof APPEARANCE_OPTIONS.accentMode;
  companionEasterEggs: boolean;
};

export const APPEARANCE_STORAGE_KEY = "paperclip.appearance";
export const DEFAULT_APPEARANCE: AppearancePreferences = {
  preset: "classic-studio",
  radiusScale: "rounded",
  density: "comfortable",
  themeSkin: "graphite",
  accentMode: "studio",
  companionEasterEggs: true,
};

function readOption<T extends string>(options: Record<T, unknown>, value: unknown, fallback: T): T {
  return typeof value === "string" && Object.hasOwn(options, value) ? value as T : fallback;
}

export function readAppearance(): AppearancePreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? "null");
    return {
      themeSkin: readOption(APPEARANCE_OPTIONS.themeSkin, saved?.themeSkin, DEFAULT_APPEARANCE.themeSkin),
      accentMode: readOption(APPEARANCE_OPTIONS.accentMode, saved?.accentMode, DEFAULT_APPEARANCE.accentMode),
      preset: readOption(APPEARANCE_PRESETS, saved?.preset, DEFAULT_APPEARANCE.preset),
      radiusScale: readOption(APPEARANCE_OPTIONS.radiusScale, saved?.radiusScale, DEFAULT_APPEARANCE.radiusScale),
      density: readOption(APPEARANCE_OPTIONS.density, saved?.density, DEFAULT_APPEARANCE.density),
      companionEasterEggs: typeof saved?.companionEasterEggs === "boolean" ? saved.companionEasterEggs : DEFAULT_APPEARANCE.companionEasterEggs,
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function resolveStudioAccent(accentMode: AppearancePreferences["accentMode"], companyPrefix?: string) {
  if (accentMode !== "studio") return accentMode;
  const prefix = companyPrefix?.trim().toUpperCase() ?? "AIG";
  const known: Record<string, "indigo" | "violet" | "emerald"> = { AIG: "indigo", KMS: "violet", VOX: "emerald" };
  const accents = ["indigo", "emerald", "violet", "amber", "rose"] as const;
  return known[prefix] ?? accents[Array.from(prefix).reduce((sum, char) => sum + char.charCodeAt(0), 0) % accents.length]!;
}
