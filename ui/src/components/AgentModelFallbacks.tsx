import { ArrowDown, ArrowUp, X } from "lucide-react";
import { MAX_AGENT_MODEL_FALLBACKS, type AgentModelFallback } from "@paperclipai/shared";
import { uiText } from "@/i18n/ui";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { SelectField } from "./ui/select-field";

export function AgentModelFallbacks({ entries, onChange }: {
  entries: AgentModelFallback[];
  onChange: (entries: AgentModelFallback[]) => void;
}) {
  function update(index: number, patch: Partial<AgentModelFallback>) {
    onChange(entries.map((entry, i) => i === index ? { ...entry, ...patch } : entry));
  }

  function move(index: number, offset: number) {
    const reordered = [...entries];
    const [entry] = reordered.splice(index, 1);
    reordered.splice(index + offset, 0, entry!);
    onChange(reordered);
  }

  return <div className="space-y-2">
    <h3 className="text-sm font-medium">{uiText("Model fallbacks")}</h3>
    <p className="text-xs text-muted-foreground">
      {uiText("On confirmed provider quota exhaustion, try these models in order on the same task when safe to continue. Cross-adapter fallbacks use local sign-in.")}
    </p>
    {entries.map((entry, index) => <div key={index} className="flex flex-wrap items-center gap-1.5">
      <SelectField aria-label={uiText("Fallback adapter")} value={entry.adapterType ?? ""} className="w-44"
        onValueChange={(value) => update(index, { adapterType: (value || undefined) as AgentModelFallback["adapterType"] })}
        options={[
          { value: "", label: uiText("Current adapter") },
          { value: "codex_local", label: "Codex CLI" },
          { value: "antigravity_local", label: "Google Antigravity" },
        ]} />
      <Input aria-label={uiText("Fallback model ID")} placeholder={uiText("Fallback model ID")} className="min-w-36 flex-1"
        value={entry.model} maxLength={200} onChange={(event) => update(index, { model: event.target.value })} />
      <SelectField aria-label={uiText("Thinking effort")} value={entry.effort ?? ""} className="w-28"
        onValueChange={(value) => update(index, { effort: (value || undefined) as AgentModelFallback["effort"] })}
        options={[
          { value: "", label: uiText("Default") },
          { value: "low", label: uiText("Low") },
          { value: "medium", label: uiText("Medium") },
          { value: "high", label: uiText("High") },
          { value: "xhigh", label: uiText("Extra high") },
        ]} />
      <Button type="button" variant="ghost" size="icon" aria-label={uiText("Move up")} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp /></Button>
      <Button type="button" variant="ghost" size="icon" aria-label={uiText("Move down")} disabled={index === entries.length - 1} onClick={() => move(index, 1)}><ArrowDown /></Button>
      <Button type="button" variant="ghost" size="icon" aria-label={uiText("Remove fallback")}
        onClick={() => onChange(entries.filter((_, i) => i !== index))}><X /></Button>
    </div>)}
    <Button type="button" variant="outline" size="sm" disabled={entries.length >= MAX_AGENT_MODEL_FALLBACKS}
      onClick={() => onChange([...entries, { model: "" }])}>{uiText("Add fallback model")}</Button>
  </div>;
}
