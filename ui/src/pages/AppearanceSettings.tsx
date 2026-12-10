import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { CHARACTER_ACTIONS, type CharacterActionId } from "@paperclipai/shared";
import { useEffect, useRef, useState } from "react";
import { appearanceForPalette, CLIPLAB_NATIVE_STATES, type LiveCharacterAnimationId } from "@paperclipai/shared";
import { AgentCharacter } from "@/components/AgentCharacter";
import { Button } from "@/components/ui/button";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { Check } from "lucide-react";
import { SelectField } from "@/components/ui/select-field";
import { useAppearance } from "@/context/AppearanceContext";
import { useTheme } from "@/context/ThemeContext";
import { getUiLocale, uiText, useUiLocale } from "@/i18n/ui";
import { APPEARANCE_OPTIONS, APPEARANCE_PRESETS, type AppearancePreferences } from "@/lib/appearance";
import { cn } from "@/lib/utils";

const previewPalettes = [
  ["bubblegum-sky", "Default palette"],
  ["pink-lemonade", "Pink Lemonade"],
  ["orchid-peach", "Orchid Peach"],
  ["coral-mint", "Coral Mint"],
  ["lime-lagoon", "Lime Lagoon"],
  ["arctic-blue", "Arctic Blue"],
  ["solar-flare", "Solar Flare"],
  ["violet-ember", "Violet Ember"],
] as const;

export function AppearanceSettings() {
  useUiLocale();
  const { preferences, updateAppearance } = useAppearance();
  const { preference, setTheme } = useTheme();
  const { setBreadcrumbs } = useBreadcrumbs();
  useEffect(() => {
    setBreadcrumbs([{ label: uiText("Settings"), href: "/company/settings" }, { label: uiText("Appearance") }]);
  }, [setBreadcrumbs, getUiLocale()]);
  const [action, setAction] = useState<CharacterActionId | null>(null);

  const [palette, setPalette] = useState<(typeof previewPalettes)[number][0]>("bubblegum-sky");
  type LiveNativeStateId = LiveCharacterAnimationId;
  const [expression, setExpression] = useState<LiveNativeStateId>("idle");
  const [replay, setReplay] = useState(0);
  const [pokeExpression, setPokeExpression] = useState<LiveNativeStateId | null>(null);
  const pokeTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(pokeTimer.current), []);
  useEffect(() => {
    if (!preferences.companionEasterEggs) setPokeExpression(null);
  }, [preferences.companionEasterEggs]);
  const animation = CLIPLAB_NATIVE_STATES.find(item => item.id === expression)!;
  function play(id: LiveNativeStateId) {
    setExpression(id);
    setPokeExpression(null);
    window.clearTimeout(pokeTimer.current);
    setReplay(previous => previous + 1);
  }
  function poke() {
    if (!preferences.companionEasterEggs) return;
    setPokeExpression("playful");
    setReplay(previous => previous + 1);
    window.clearTimeout(pokeTimer.current);
    pokeTimer.current = window.setTimeout(() => setPokeExpression(null), 1600);
  }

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
      </section>
      <section aria-labelledby="companion-preview-heading" className="appearance-card flex flex-col gap-4 border p-4">
        <h2 id="companion-preview-heading" className="font-semibold">{uiText("Companion pet preview")}</h2>
        <div className="companion-preview-stage flex justify-center rounded-lg border p-4">
          <button type="button" aria-label={uiText("Poke preview pet")} onClick={poke}
            className="inline-flex cursor-pointer rounded-full focus-visible:outline-2 focus-visible:outline-ring">
            <AgentCharacter appearance={appearanceForPalette(palette)} size={112} action={action} animationOverride={pokeExpression ?? expression}
              animationReplay={replay} trackingScope="page" />
          </button>
        </div>
        <h3 className="text-sm font-medium">{uiText("3D Actions")}</h3>
        <div role="group" aria-label={uiText("3D Actions")} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Button type="button" size="sm" aria-pressed={action === null} variant={action === null ? "secondary" : "outline"}
            className="rounded-full" onClick={() => setAction(null)}>{uiText("No pet action")}</Button>
          {CHARACTER_ACTIONS.map(item => <Button key={item.id} type="button" size="sm" aria-pressed={action === item.id}
            variant={action === item.id ? "secondary" : "outline"} className="rounded-full" onClick={() => setAction(current => current === item.id ? null : item.id)}>{uiText(item.id === "debugging" || item.id === "awaiting_boss" ? `Pet action: ${item.id}` : item.label)}</Button>)}
        </div>
        <h3 className="text-sm font-medium">{uiText("Facial expressions (layer with actions)")}</h3>
        <div role="group" aria-label={uiText("Facial expressions (layer with actions)")} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {CLIPLAB_NATIVE_STATES.map(({ id }) => <Button key={id} type="button" size="sm"
            aria-pressed={expression === id} variant={expression === id ? "secondary" : "outline"}
            className="rounded-full" onClick={() => play(id)}>{uiText(`Pet state: ${id}`)}</Button>)}
        </div>
        <p role="status" className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">
          <code className="font-mono text-foreground">{uiText(action === "debugging" || action === "awaiting_boss" ? `Pet action: ${action}` : CHARACTER_ACTIONS.find(item => item.id === action)?.label ?? "No pet action")} + {uiText(`Pet state: ${pokeExpression ?? expression}`)}</code>
          <span>{uiText(CHARACTER_ACTIONS.find(item => item.id === action)?.description ?? animation.description)}</span>
        </p>
        <p className="text-sm text-muted-foreground">{uiText("Layer actions and expressions freely. Poking the pet keeps its current action playing.")}</p>
        <div role="group" aria-label={uiText("Preview palette")} className="flex flex-wrap gap-2">
          {previewPalettes.map(([id, label]) => <button key={id} type="button" aria-label={uiText(label)} title={uiText(label)}
            aria-pressed={palette === id} onClick={() => setPalette(id)}
            className="companion-preview-swatch size-7 rounded-full border focus-visible:outline-2 focus-visible:outline-ring"
            style={{ backgroundImage: `linear-gradient(var(--agent-cap-v1-${id}-a), var(--agent-cap-v1-${id}-b))` }} />)}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <div className="flex items-center gap-2 text-sm font-medium">
            <ToggleSwitch aria-label={uiText("Companion Easter eggs")} checked={preferences.companionEasterEggs}
              onCheckedChange={companionEasterEggs => updateAppearance({ companionEasterEggs })} />
            {uiText("Companion Easter eggs")}
          </div>
          <Button type="button" variant="outline" size="sm" onClick={poke}>{uiText("Poke test")}</Button>
        </div>
      </section>
    </div>
  );
}
