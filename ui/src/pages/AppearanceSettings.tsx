import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { Check } from "lucide-react";
import { SelectField } from "@/components/ui/select-field";
import { useAppearance } from "@/context/AppearanceContext";
import { useTheme } from "@/context/ThemeContext";
import { uiText, useUiLocale } from "@/i18n/ui";
import { APPEARANCE_OPTIONS, APPEARANCE_PRESETS, type AppearancePreferences } from "@/lib/appearance";
import { cn } from "@/lib/utils";

export function AppearanceSettings() {
  useUiLocale();
  const { preferences, updateAppearance } = useAppearance();
  const { preference, setTheme } = useTheme();

  return (
    <div className="appearance-settings mx-auto flex max-w-3xl flex-col px-6 py-8">
      <header>
        <h1 className="text-2xl font-semibold">{uiText("Appearance")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{uiText("Choose your layout, theme, and interface details.")}</p>
      </header>
      <section aria-label={uiText("Appearance presets")} className="grid gap-3 sm:grid-cols-2">
        {Object.entries(APPEARANCE_PRESETS).map(([id, preset]) => {
          const active = preferences.preset === id;
          return (
            <button key={id} type="button" aria-pressed={active}
              onClick={() => updateAppearance({ preset: id as AppearancePreferences["preset"] })}
              className={cn("appearance-card flex flex-col gap-3 border p-4 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring", active && "border-primary")}>
              <div aria-hidden="true" className="appearance-preview flex h-24 w-full overflow-hidden border">
                <div className={cn("appearance-preview-nav flex flex-col gap-2 border-r p-2", preset.navigation === "rail" ? "w-8" : "w-24")}>
                  <span className="h-2 rounded-full bg-muted-foreground/40" />
                  <span className="h-2 w-2/3 rounded-full bg-muted-foreground/25" />
                  <span className="h-2 rounded-full bg-muted-foreground/25" />
                </div>
                {preset.navigation === "rail" && <div className="appearance-preview-nav w-14 border-r" />}
                <div className="flex flex-1 items-end justify-center p-3">
                  <span className="appearance-preview-elevated h-5 w-3/4 rounded-full border" />
                </div>
              </div>
              <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                {uiText(preset.title)}
                {preset.recommended && <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{uiText("Recommended")}</span>}
                {active && <span className="flex items-center gap-1 text-xs"><Check className="size-3" />{uiText("Active appearance")}</span>}
              </span>
              <span className="text-sm text-muted-foreground">{uiText(preset.description)}</span>
            </button>
          );
        })}
      </section>
      <section aria-label={uiText("Theme skins")} className="grid gap-3 sm:grid-cols-3">
        {Object.entries(APPEARANCE_OPTIONS.themeSkin).map(([id, label]) => <button key={id} type="button" data-skin-swatch={id}
          aria-pressed={preferences.themeSkin === id} onClick={() => updateAppearance({ themeSkin: id as AppearancePreferences["themeSkin"] })}
          className="appearance-card theme-swatch flex flex-col gap-3 border p-4 text-left">
          <span className="theme-swatch-preview h-12 rounded-lg border" aria-hidden />
          <span className="text-sm font-medium">{uiText(label)}</span>
        </button>)}
      </section>
      <section aria-label={uiText("Studio accent")} className="flex flex-wrap gap-2">
        {Object.entries(APPEARANCE_OPTIONS.accentMode).map(([id, label]) => <button key={id} type="button" data-accent-swatch={id}
          aria-pressed={preferences.accentMode === id} onClick={() => updateAppearance({ accentMode: id as AppearancePreferences["accentMode"] })}
          className="accent-swatch flex items-center gap-2 rounded-full border px-3 py-1 text-sm">
          <span className="accent-swatch-dot size-2 rounded-full" aria-hidden />{uiText(label)}
        </button>)}
      </section>
      <label className="flex flex-col gap-2 text-sm font-medium">
        {uiText("Color theme")}
        <SelectField value={preference} aria-label={uiText("Color theme")} onValueChange={value => setTheme(value as typeof preference)}>
          <option value="light">{uiText("Light")}</option>
          <option value="dark">{uiText("Dark")}</option>
          <option value="system">{uiText("Follow system")}</option>
        </SelectField>
      </label>
      <section className="grid gap-3 sm:grid-cols-2" aria-label={uiText("Appearance details")}>
        <label className="flex flex-col gap-2 text-sm font-medium">
          {uiText("Corner style")}
          <SelectField value={preferences.radiusScale} aria-label={uiText("Corner style")} onValueChange={value => updateAppearance({ radiusScale: value as AppearancePreferences["radiusScale"] })}>
            {Object.entries(APPEARANCE_OPTIONS.radiusScale).map(([value, label]) => <option key={value} value={value}>{uiText(label)}</option>)}
          </SelectField>
        </label>
        <label className="flex flex-col gap-2 text-sm font-medium">
          {uiText("Interface density")}
          <SelectField value={preferences.density} aria-label={uiText("Interface density")} onValueChange={value => updateAppearance({ density: value as AppearancePreferences["density"] })}>
            {Object.entries(APPEARANCE_OPTIONS.density).map(([value, label]) => <option key={value} value={value}>{uiText(label)}</option>)}
          </SelectField>
        </label>
        <div className="flex items-center gap-2 text-sm font-medium">
          <ToggleSwitch aria-label={uiText("Companion Easter eggs")} checked={preferences.companionEasterEggs}
            onCheckedChange={companionEasterEggs => updateAppearance({ companionEasterEggs })} />
          {uiText("Companion Easter eggs")}
        </div>
      </section>
    </div>
  );
}
