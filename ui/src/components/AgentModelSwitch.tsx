import { useState } from "react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ChevronDown, RotateCcw, X } from "lucide-react";
import { agentModelSwitchEffortSchema, type Agent, type BatchSwitchAgentModel, type SwitchAgentModel } from "@paperclipai/shared";
import { listAdapterOptions } from "@/adapters/metadata";
import { getAdapterLabel } from "@/adapters/adapter-display-registry";
import { agentsApi } from "@/api/agents";
import { useOptionalToastActions } from "@/context/ToastContext";
import { uiText, useUiLocale } from "@/i18n/ui";
import { queryKeys } from "@/lib/queryKeys";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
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

function canSwitchModel(agent: Agent) {
  return agent.status !== "terminated" && agent.status !== "pending_approval";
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

export function AgentModelActions({ agent, column = false, disabled = false }: {
  agent: Agent;
  column?: boolean;
  disabled?: boolean;
}) {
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
  const backup = agent.runtimeConfig.primaryModelBackup;
  const fallbacks = agent.runtimeConfig.modelFallbacks ?? [];
  const model = typeof agent.adapterConfig.model === "string" ? agent.adapterConfig.model.trim() : "";
  const adapterLabel = getAdapterLabel(agent.adapterType);
  const interactive = canSwitchModel(agent);
  const modelLabel = model || (column ? "—" : uiText("Default model"));
  const originalModel = backup && uiText("Original primary model {{model}}", {
    model: backup.model || uiText("Default model"),
  });
  const label = (
    <>
      <span className="flex min-w-0 items-center gap-1">
        <span className="truncate font-mono" title={model || undefined}>{modelLabel}</span>
        {backup && (
          <span className="shrink-0 rounded-full bg-(--chip-match-title-bg) px-1.5 text-(length:--text-micro) text-(--chip-match-title-fg)" title={originalModel}>
            {uiText("Fallback active")}
          </span>
        )}
        {interactive && !disabled && (
          <ChevronDown aria-hidden="true" className="size-3 shrink-0 opacity-0 transition-opacity group-hover/agent:opacity-100 group-focus-visible/model:opacity-100 group-data-[state=open]/model:opacity-100 pointer-coarse:opacity-100" />
        )}
      </span>
      {column && (
        <span className="block truncate font-mono text-(length:--text-micro) text-muted-foreground/70" title={adapterLabel}>
          {adapterLabel}
        </span>
      )}
    </>
  );
  const labelClass = "min-w-0 text-left text-xs leading-tight text-muted-foreground";
  if (!interactive) return <span className={labelClass}>{label}</span>;

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={disabled || switchModel.isPending}
            aria-label={uiText("Switch model for {{name}} · {{model}}", { name: agent.name, model: model || uiText("Default model") })}
            className={cn(
              labelClass,
              "group/model relative z-10 block max-w-full cursor-pointer rounded-sm outline-none transition-colors enabled:hover:bg-accent/50 enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent/50 data-[state=open]:text-foreground disabled:cursor-default",
            )}
          >
            {label}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64" onCloseAutoFocus={(event) => {
          if (customOpen) event.preventDefault();
        }}>
          {backup && (
            <>
              <DropdownMenuItem onSelect={() => switchModel.mutate({ mode: "restore" })}>
                <RotateCcw aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block">{uiText("Restore original primary model")}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground" title={backup.model ?? undefined}>
                    {backup.model || uiText("Default model")}
                  </span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {fallbacks.length > 0 && <DropdownMenuLabel className="text-xs text-muted-foreground">{uiText("Fallback models")}</DropdownMenuLabel>}
          {fallbacks.map((fallback, index) => (
            <DropdownMenuItem key={index} onSelect={() => switchModel.mutate({ mode: "fallback", fallbackIndex: index })}>
              <span className="min-w-0">
                <span className="block truncate font-mono text-xs" title={fallback.model}>{fallback.model}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {getAdapterLabel(fallback.adapterType ?? agent.adapterType)}{fallback.effort && ` · ${fallback.effort}`}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
          {fallbacks.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuLabel className="text-xs text-muted-foreground">{uiText("Preset models")}</DropdownMenuLabel>
          {codexPresets.map((model) => (
            <DropdownMenuItem key={model} onSelect={() => switchModel.mutate({ mode: "custom", adapterType: "codex_local", model })}>
              <span className="font-mono text-xs">{model}</span>
              <span className="ml-auto text-xs text-muted-foreground">Codex</span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setCustomOpen(true)}>{uiText("Custom model…")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {customOpen && <CustomModelDialog initialAdapter={agent.adapterType}
        description={uiText("Switch the model for {{name}}.", { name: agent.name })}
        pending={switchModel.isPending} onClose={() => setCustomOpen(false)} onSubmit={switchModel.mutate} />}
    </>
  );
}

type BatchDialog =
  | { title: string; count: number; request: BatchSwitchAgentModel }
  | { agentIds: string[] };

export function useAgentModelRoster(scope: string) {
  const toast = useOptionalToastActions();
  const client = useQueryClient();
  const [state, setState] = useState<{
    scope: string;
    ids: string[] | null;
    dialog: BatchDialog | null;
  }>({ scope, ids: null, dialog: null });

  if (state.scope !== scope) setState({ scope, ids: null, dialog: null });

  const batch = useMutation({
    mutationFn: ({ companyId, request }: { companyId: string; scope: string; request: BatchSwitchAgentModel }) =>
      agentsApi.batchSwitchModel(companyId, request),
    onSuccess: async (result, submitted) => {
      const delayed = result.updated.filter((agent) => agent.appliesOnNextRun).length;
      const reasons = result.skipped.slice(0, 3).map((agent) => `${agent.name} · ${uiText(agent.reason)}`);
      if (delayed) reasons.unshift(uiText("Changes apply on the next run for {{count}} agents.", { count: delayed }));
      toast?.pushToast({
        title: uiText("Updated {{updated}} · Skipped {{skipped}}", { updated: result.updatedCount, skipped: result.skippedCount }),
        body: reasons.join("\n") || undefined,
        tone: result.skippedCount ? "info" : "success",
      });
      await refreshModels(client, submitted.companyId, result.updated.map((agent) => agent.id));
      setState((current) => current.scope === submitted.scope
        ? { ...current, dialog: null, ids: current.ids ? [] : null }
        : current);
    },
    onError: async (error, submitted) => {
      toast?.pushToast({ title: uiText("Model switch failed"), body: uiText(error.message), tone: "error" });
      await refreshModels(client, submitted.companyId, []);
    },
  });

  return {
    ids: state.ids,
    dialog: state.dialog,
    pending: batch.isPending,
    setIds: (ids: string[] | null) => setState((current) => ({ ...current, ids })),
    setDialog: (dialog: BatchDialog | null) => setState((current) => ({ ...current, dialog })),
    submit: (companyId: string, request: BatchSwitchAgentModel) => batch.mutate({ companyId, scope, request }),
  };
}

type ModelRoster = ReturnType<typeof useAgentModelRoster>;

function hasUnswitchedFallback(agent: Agent) {
  return !agent.runtimeConfig.primaryModelBackup && Boolean(agent.runtimeConfig.modelFallbacks?.length);
}

export function AgentModelRosterMenu({ agents, filtered, roster, showList }: {
  agents: Agent[];
  filtered: Agent[];
  roster: ModelRoster;
  showList: () => void;
}) {
  const eligible = agents.filter(canSwitchModel);
  const fallbackCount = eligible.filter(hasUnswitchedFallback).length;
  const restoreCount = eligible.filter((agent) => agent.runtimeConfig.primaryModelBackup).length;

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={roster.pending}>
          {uiText("Model switching")}
          {restoreCount > 0 && (
            <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">{restoreCount}</span>
          )}
          <ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={(event) => {
        if (roster.dialog) event.preventDefault();
      }}>
        <DropdownMenuItem disabled={fallbackCount === 0} onSelect={() => roster.setDialog({
          title: "Switch all to fallback models",
          count: fallbackCount,
          request: { mode: "fallback", filter: { onlyWithFallback: true, onlyUnswitched: true } },
        })}>
          {uiText("Switch all to fallback models")}
          <span className="ml-auto pl-3 text-xs tabular-nums text-muted-foreground">{fallbackCount}</span>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={restoreCount === 0} onSelect={() => roster.setDialog({
          title: "Restore all original primary models",
          count: restoreCount,
          request: { mode: "restore", filter: { onlySwitched: true } },
        })}>
          {uiText("Restore all original primary models")}
          <span className="ml-auto pl-3 text-xs tabular-nums text-muted-foreground">{restoreCount}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={roster.ids !== null || !filtered.some(canSwitchModel)} onSelect={() => {
          roster.setIds([]);
          showList();
        }}>
          {uiText("Batch select…")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AgentModelSelectionCheckbox({ agent, roster }: { agent: Agent; roster: ModelRoster }) {
  const ids = roster.ids;
  if (!ids) return null;

  return (
    <Checkbox
      className="relative z-10 cursor-pointer"
      aria-label={uiText("Select {{name}}", { name: agent.name })}
      disabled={!canSwitchModel(agent) || roster.pending}
      checked={ids.includes(agent.id)}
      onCheckedChange={(checked) => roster.setIds(checked
        ? [...ids, agent.id]
        : ids.filter((id) => id !== agent.id))}
    />
  );
}

export function AgentModelSelectionBar({ filtered, roster }: { filtered: Agent[]; roster: ModelRoster }) {
  const ids = roster.ids;
  if (!ids) return null;

  const eligible = filtered.filter(canSwitchModel);
  const selected = eligible.filter((agent) => ids.includes(agent.id));
  const selectedIds = selected.map((agent) => agent.id);
  const fallbackIds = selected.filter(hasUnswitchedFallback).map((agent) => agent.id);
  const restoreIds = selected.filter((agent) => agent.runtimeConfig.primaryModelBackup).map((agent) => agent.id);
  return (
    <div role="group" aria-label={uiText("Batch model actions")}
      className="sticky top-2 z-20 mx-auto flex w-fit max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border bg-popover px-2 py-1.5 text-popover-foreground shadow-md">
      <label className="flex cursor-pointer items-center gap-2 whitespace-nowrap px-1 text-xs">
        <Checkbox disabled={!eligible.length || roster.pending}
          checked={selected.length === 0 ? false : selected.length === eligible.length ? true : "indeterminate"}
          onCheckedChange={(checked) => roster.setIds(checked ? eligible.map((agent) => agent.id) : [])}
        />
        {uiText("Select all filtered agents")}
      </label>
      <span aria-live="polite" className="whitespace-nowrap border-l border-border pl-3 text-xs tabular-nums text-muted-foreground">
        {uiText("{{count}} selected", { count: selected.length })}
      </span>
      <div className="flex flex-wrap items-center gap-0.5">
        <Button type="button" size="xs" variant="ghost" disabled={roster.pending || !fallbackIds.length}
          onClick={() => roster.setDialog({
            title: "Switch to fallback model", count: fallbackIds.length, request: { mode: "fallback", agentIds: fallbackIds },
          })}>
          {uiText("Switch to fallback model")}
        </Button>
        <Button type="button" size="xs" variant="ghost" disabled={roster.pending || !selectedIds.length}
          onClick={() => roster.setDialog({ agentIds: selectedIds })}>
          {uiText("Specify model")}
        </Button>
        <Button type="button" size="xs" variant="ghost" disabled={roster.pending || !restoreIds.length}
          onClick={() => roster.setDialog({
            title: "Restore original primary model", count: restoreIds.length, request: { mode: "restore", agentIds: restoreIds },
          })}>
          {uiText("Restore original primary model")}
        </Button>
      </div>
      <Button type="button" size="xs" variant="ghost" className="text-muted-foreground"
        disabled={roster.pending} onClick={() => roster.setIds(null)}>
        <X aria-hidden="true" className="size-3" />{uiText("Exit batch selection")}
      </Button>
    </div>
  );
}

export function AgentModelBatchDialog({ companyId, roster }: { companyId: string; roster: ModelRoster }) {
  const { dialog, pending } = roster;
  if (!dialog) return null;

  const close = () => roster.setDialog(null);
  if ("agentIds" in dialog) {
    return (
      <CustomModelDialog initialAdapter="codex_local"
        description={uiText("This action targets {{count}} agents.", { count: dialog.agentIds.length })}
        pending={pending} onClose={close}
        onSubmit={(target) => roster.submit(companyId, { ...target, agentIds: dialog.agentIds })}
      />
    );
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{uiText(dialog.title)}</DialogTitle>
          <DialogDescription>{uiText("This action targets {{count}} agents.", { count: dialog.count })}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="sm:justify-between">
          <Button type="button" variant="outline" disabled={pending} onClick={close}>{uiText("Cancel")}</Button>
          <Button type="button" disabled={pending} onClick={() => roster.submit(companyId, dialog.request)}>{uiText("Confirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
