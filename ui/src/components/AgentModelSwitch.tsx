import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { agentModelSwitchEffortSchema, type Agent, type BatchSwitchAgentModel, type SwitchAgentModel } from "@paperclipai/shared";
import { listAdapterOptions } from "@/adapters/metadata";
import { getAdapterLabel } from "@/adapters/adapter-display-registry";
import { agentsApi } from "@/api/agents";
import { useOptionalToastActions } from "@/context/ToastContext";
import { uiText, useUiLocale } from "@/i18n/ui";
import { queryKeys } from "@/lib/queryKeys";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Input } from "./ui/input";
import { SelectField } from "./ui/select-field";

type CustomModel = Extract<SwitchAgentModel, { mode: "custom" }>;
type Effort = NonNullable<CustomModel["effort"]>;

const codexPresets = ["gpt-6.2-sol", "gpt-6.2-astra"];

function refreshModels(client: QueryClient, companyId: string, ids: string[]) {
  return Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.agents.list(companyId) }),
    client.invalidateQueries({ queryKey: ["agents", "detail"] }),
    ...ids.map((id) => client.invalidateQueries({ queryKey: queryKeys.agents.configRevisions(id) })),
  ]);
}

export function AgentModelBadge({ agent }: { agent: Agent }) {
  useUiLocale();
  const backup = agent.runtimeConfig.primaryModelBackup;
  const model = (typeof agent.adapterConfig.model === "string" && agent.adapterConfig.model) || uiText("Default model");
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      <Badge variant={backup ? "secondary" : "outline"}>
        {uiText(backup ? "Fallback active" : "Primary model")}
      </Badge>
      <span className="truncate text-xs text-muted-foreground" title={model}>{model}</span>
      {backup && (
        <span className="truncate text-xs text-muted-foreground" title={getAdapterLabel(backup.adapterType)}>
          {uiText("Original primary model {{model}}", { model: backup.model ?? uiText("Default model") })}
        </span>
      )}
    </span>
  );
}

function CustomModelDialog({ initialAdapter, description, pending, onClose, onSubmit }: {
  initialAdapter: string;
  description: string;
  pending: boolean;
  onClose: () => void;
  onSubmit: (target: CustomModel) => void;
}) {
  const [adapterType, setAdapterType] = useState(initialAdapter);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState<Effort | "">("");
  const options = listAdapterOptions().filter((option) => !option.comingSoon && !option.hidden);
  if (!options.some((option) => option.value === initialAdapter)) {
    options.unshift({ value: initialAdapter, label: getAdapterLabel(initialAdapter), comingSoon: false, hidden: false, experimental: false });
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{uiText("Specify model")}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          if (model.trim() && !pending) onSubmit({ mode: "custom", adapterType, model: model.trim(), effort: effort || undefined });
        }}>
          <div className="space-y-1">
            <label htmlFor="model-switch-adapter" className="text-sm font-medium">{uiText("Adapter")}</label>
            <SelectField id="model-switch-adapter" options={options} value={adapterType} onValueChange={setAdapterType} disabled={pending} />
          </div>
          <div className="space-y-1">
            <label htmlFor="model-switch-model" className="text-sm font-medium">{uiText("Model ID")}</label>
            <Input id="model-switch-model" value={model} onChange={(event) => setModel(event.target.value)} maxLength={200} required disabled={pending} />
            <div className="flex flex-wrap gap-2">
              {codexPresets.map((preset) => (
                <Button key={preset} type="button" variant="outline" size="xs" disabled={pending} onClick={() => {
                  setAdapterType("codex_local");
                  setModel(preset);
                  setEffort("");
                }}>{preset}</Button>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor="model-switch-effort" className="text-sm font-medium">{uiText("Reasoning effort")}</label>
            <SelectField id="model-switch-effort" value={effort} disabled={pending}
              onValueChange={(value) => setEffort(value as Effort | "")}
              options={[
                { value: "", label: uiText("Adapter default") },
                ...agentModelSwitchEffortSchema.options.map((value) => ({ value, label: value })),
              ]}
            />
          </div>
          <DialogFooter className="sm:justify-between">
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>{uiText("Cancel")}</Button>
            <Button type="submit" disabled={pending || !model.trim()}>{uiText("Switch model")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AgentModelActions({ agent, disabled = false }: { agent: Agent; disabled?: boolean }) {
  useUiLocale();
  const [customOpen, setCustomOpen] = useState(false);
  const toast = useOptionalToastActions();
  const client = useQueryClient();
  const switchModel = useMutation({
    mutationFn: (target: SwitchAgentModel) => agentsApi.switchModel(agent.id, target),
    onSuccess: async ({ appliesOnNextRun }, target) => {
      setCustomOpen(false);
      toast?.pushToast({
        title: uiText(target.mode === "restore" ? "Original primary model restored" : "Model switched"),
        body: appliesOnNextRun ? uiText("The change applies on the next run.") : undefined,
        tone: "success",
      });
      await refreshModels(client, agent.companyId, [agent.id]);
    },
    onError: (error) => toast?.pushToast({ title: uiText("Model switch failed"), body: uiText(error.message), tone: "error" }),
  });
  if (agent.status === "terminated" || agent.status === "pending_approval") return null;
  const busy = disabled || switchModel.isPending;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {agent.runtimeConfig.primaryModelBackup && (
        <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => switchModel.mutate({ mode: "restore" })}>
          {uiText("Restore original primary model")}
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="sm" variant="outline" disabled={busy}>
            {uiText("Switch model")} <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {agent.runtimeConfig.modelFallbacks?.map((fallback, index) => (
            <DropdownMenuItem key={index} onSelect={() => switchModel.mutate({ mode: "fallback", fallbackIndex: index })}>
              {uiText("Fallback model")} · {getAdapterLabel(fallback.adapterType ?? agent.adapterType)} · {fallback.model}
              {fallback.effort && ` · ${fallback.effort}`}
            </DropdownMenuItem>
          ))}
          {Boolean(agent.runtimeConfig.modelFallbacks?.length) && <DropdownMenuSeparator />}
          {codexPresets.map((model) => (
            <DropdownMenuItem key={model} onSelect={() => switchModel.mutate({ mode: "custom", adapterType: "codex_local", model })}>
              Codex · {model}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => setCustomOpen(true)}>{uiText("Specify model")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {customOpen && <CustomModelDialog initialAdapter={agent.adapterType}
        description={uiText("Switch the model for {{name}}.", { name: agent.name })}
        pending={switchModel.isPending} onClose={() => setCustomOpen(false)} onSubmit={switchModel.mutate} />}
    </div>
  );
}

export function useAgentModelSelection(scope: string) {
  const [state, setState] = useState<{ scope: string; ids: string[] }>({ scope, ids: [] });
  const ids = state.scope === scope ? state.ids : [];
  const setIds = (next: string[]) => setState({ scope, ids: next });
  return { ids, setIds };
}

export function AgentModelListRow({ agent, selection, children }: {
  agent: Agent;
  selection: ReturnType<typeof useAgentModelSelection>;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border py-2 last:border-b-0">
      <Checkbox
        aria-label={uiText("Select {{name}}", { name: agent.name })}
        checked={selection.ids.includes(agent.id)}
        onCheckedChange={(checked) => selection.setIds(checked
          ? [...selection.ids, agent.id]
          : selection.ids.filter((id) => id !== agent.id))}
      />
      <div className="min-w-0 flex-1">{children}</div>
      <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto">
        <AgentModelBadge agent={agent} />
        <AgentModelActions agent={agent} />
      </div>
    </div>
  );
}

export function AgentModelRosterToolbar({ companyId, agents, filtered, selection, showList }: {
  companyId: string;
  agents: Agent[];
  filtered: Agent[];
  selection: ReturnType<typeof useAgentModelSelection>;
  showList: () => void;
}) {
  useUiLocale();
  const toast = useOptionalToastActions();
  const client = useQueryClient();
  const [confirmation, setConfirmation] = useState<{ title: string; count: number; request: BatchSwitchAgentModel } | null>(null);
  const [customIds, setCustomIds] = useState<string[] | null>(null);
  const selected = filtered.filter((agent) => selection.ids.includes(agent.id));
  const selectedIds = selected.map((agent) => agent.id);
  const eligible = agents.filter((agent) => agent.status !== "terminated" && agent.status !== "pending_approval");
  const geminiCount = eligible.filter((agent) => agent.adapterType === "antigravity_local" && agent.runtimeConfig.modelFallbacks?.length).length;
  const restoreCount = eligible.filter((agent) => agent.runtimeConfig.primaryModelBackup).length;
  const batch = useMutation({
    mutationFn: (request: BatchSwitchAgentModel) => agentsApi.batchSwitchModel(companyId, request),
    onSuccess: async (result) => {
      setConfirmation(null);
      setCustomIds(null);
      selection.setIds([]);
      const delayed = result.updated.filter((agent) => agent.appliesOnNextRun).length;
      const reasons = result.skipped.slice(0, 3).map((agent) => `${agent.name} · ${uiText(agent.reason)}`);
      if (delayed) reasons.unshift(uiText("Changes apply on the next run for {{count}} agents.", { count: delayed }));
      toast?.pushToast({
        title: uiText("Updated {{updated}} · Skipped {{skipped}}", { updated: result.updatedCount, skipped: result.skippedCount }),
        body: reasons.join("\n") || undefined,
        tone: result.skippedCount ? "info" : "success",
      });
      await refreshModels(client, companyId, result.updated.map((agent) => agent.id));
    },
    onError: async (error) => {
      toast?.pushToast({ title: uiText("Model switch failed"), body: uiText(error.message), tone: "error" });
      await refreshModels(client, companyId, []);
    },
  });
  const confirm = (title: string, count: number, request: BatchSwitchAgentModel) => setConfirmation({ title, count, request });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={!geminiCount || batch.isPending}
        onClick={() => confirm("All Gemini → fallback models", geminiCount, { mode: "fallback", filter: { adapterType: "antigravity_local", onlyWithFallback: true } })}>
        {uiText("All Gemini → fallback models")}
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={!restoreCount || batch.isPending}
        onClick={() => confirm("Restore all original primary models", restoreCount, { mode: "restore", filter: { onlySwitched: true } })}>
        {uiText("Restore all original primary models")}
      </Button>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox disabled={!filtered.length || batch.isPending}
          checked={selected.length === 0 ? false : selected.length === filtered.length ? true : "indeterminate"}
          onCheckedChange={(checked) => {
            selection.setIds(checked ? filtered.map((agent) => agent.id) : []);
            if (checked) showList();
          }}
        />
        {uiText("Select all filtered agents")}
      </label>
      {selectedIds.length > 0 && (
        <div role="group" aria-label={uiText("Batch model actions")} className="flex w-full flex-wrap items-center gap-2 rounded-md border border-border p-2">
          <span className="text-sm text-muted-foreground">{uiText("{{count}} selected", { count: selectedIds.length })}</span>
          <Button type="button" size="sm" variant="outline" disabled={batch.isPending}
            onClick={() => confirm("Switch selected agents to fallback models", selectedIds.length, { mode: "fallback", agentIds: selectedIds })}>
            {uiText("Switch selected agents to fallback models")}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={batch.isPending} onClick={() => setCustomIds(selectedIds)}>
            {uiText("Specify model for selected agents")}
          </Button>
          <Button type="button" size="sm" variant="secondary" disabled={batch.isPending}
            onClick={() => confirm("Restore selected agents’ original primary models", selectedIds.length, { mode: "restore", agentIds: selectedIds })}>
            {uiText("Restore selected agents’ original primary models")}
          </Button>
        </div>
      )}
      {confirmation && (
        <Dialog open onOpenChange={(open) => { if (!open && !batch.isPending) setConfirmation(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{uiText(confirmation.title)}</DialogTitle>
              <DialogDescription>{uiText("This action targets {{count}} agents.", { count: confirmation.count })}</DialogDescription>
            </DialogHeader>
            <DialogFooter className="sm:justify-between">
              <Button type="button" variant="outline" disabled={batch.isPending} onClick={() => setConfirmation(null)}>{uiText("Cancel")}</Button>
              <Button type="button" disabled={batch.isPending} onClick={() => batch.mutate(confirmation.request)}>{uiText("Confirm")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {customIds && <CustomModelDialog initialAdapter="codex_local"
        description={uiText("This action targets {{count}} agents.", { count: customIds.length })}
        pending={batch.isPending} onClose={() => setCustomIds(null)}
        onSubmit={(target) => batch.mutate({ ...target, agentIds: customIds })} />}
    </div>
  );
}
