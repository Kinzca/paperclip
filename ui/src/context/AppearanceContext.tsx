import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { APPEARANCE_PRESETS, APPEARANCE_STORAGE_KEY, DEFAULT_APPEARANCE, readAppearance, type AppearancePreferences } from "@/lib/appearance";

const AppearanceContext = createContext({
  preferences: DEFAULT_APPEARANCE,
  updateAppearance: (_update: Partial<AppearancePreferences>) => {},
});

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState(readAppearance);

  useLayoutEffect(() => {
    const { dataset } = document.documentElement;
    dataset.themeSkin = preferences.themeSkin;
    dataset.appearance = preferences.preset;
    dataset.radius = preferences.radiusScale;
    dataset.density = preferences.density;
    try {
      localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      // The current session still uses the selected appearance.
    }
  }, [preferences]);

  return (
    <AppearanceContext.Provider value={{
      preferences,
      updateAppearance: (update) => setPreferences(current => ({ ...current, ...update })),
    }}>
      {children}
    </AppearanceContext.Provider>
  );
}

export function useAppearance() {
  const context = useContext(AppearanceContext);
  return { ...context, usesIconRail: APPEARANCE_PRESETS[context.preferences.preset].navigation === "rail" };
}
