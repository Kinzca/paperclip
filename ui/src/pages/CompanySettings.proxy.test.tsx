// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { InteractionResolverGovernance } from "@paperclipai/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CompanySettings } from "./CompanySettings";

const state = vi.hoisted(() => ({
  company: { id: "company-1", name: "Studio", interactionResolverGovernance: {} as InteractionResolverGovernance },
  agents: [] as Array<{ id: string; companyId: string; name: string; role: string; status: string }>,
  update: vi.fn(),
}));
vi.mock("../context/CompanyContext", () => ({ useCompany: () => ({ companies: [state.company], selectedCompany: state.company, selectedCompanyId: state.company.id }) }));
vi.mock("../api/companies", () => ({ companiesApi: { update: state.update } }));
vi.mock("../api/agents", () => ({ agentsApi: { list: async () => state.agents } }));
vi.mock("../api/companies-query", () => ({ useAccountIdentity: () => ({ userId: "board" }) }));
vi.mock("../context/BreadcrumbContext", () => ({ useBreadcrumbs: () => ({ setBreadcrumbs: vi.fn() }) }));
vi.mock("../context/ToastContext", () => ({ useOptionalToastActions: () => null }));
vi.mock("../hooks/useCloudInstance", () => ({ useCloudInstance: () => null }));
vi.mock("../components/InteractionGovernancePanel", () => ({ InteractionGovernancePanel: () => null, applyGovernanceChange: vi.fn() }));
// Keep this suite focused on settings state and the save boundary.
vi.mock("../components/ui/select-field", () => ({ SelectField: ({ children, onValueChange, ...props }: { children: React.ReactNode; onValueChange: (value: string) => void }) => <select {...props} onChange={event => onValueChange(event.target.value)}>{children}</select> }));

beforeEach(() => {
  state.company.interactionResolverGovernance = { executiveProxy: { enabled: false }, ask_user_questions: { defaultPolicy: "human_only" } };
  state.agents = [
    { id: "producer", companyId: "company-1", name: "Producer", role: "ceo", status: "idle" },
    { id: "paused", companyId: "company-1", name: "Paused", role: "engineer", status: "paused" },
    { id: "foreign", companyId: "other", name: "Foreign", role: "ceo", status: "idle" },
  ];
  state.update.mockReset().mockImplementation(async (_id, patch) => ({ ...state.company, ...patch }));
});

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><TooltipProvider><CompanySettings section="policies" /></TooltipProvider></MemoryRouter></QueryClientProvider>));
  await vi.waitFor(() => expect(container.textContent).toContain("Producer"));
  return { container, close: async () => { await act(async () => root.unmount()); client.clear(); container.remove(); } };
}

describe("executive proxy settings", () => {
  it("validates the agent, saves defaults and preserves other governance fields", async () => {
    const { container, close } = await mount();
    try {
      const card = container.querySelector("#executive-proxy")!;
      const save = () => [...card.querySelectorAll("button")].find(button => button.textContent === "Save proxy settings")!;
      await act(async () => card.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
      expect(save().disabled).toBe(true);
      expect(card.querySelector('[role="alert"]')?.textContent).toContain("requires an active company agent");
      expect(card.textContent).not.toContain("Paused");
      expect(card.textContent).not.toContain("Foreign");
      const agent = card.querySelector<HTMLSelectElement>('select[aria-label="Proxy agent"]')!;
      await act(async () => { agent.value = "producer"; agent.dispatchEvent(new Event("change", { bubbles: true })); });
      expect(save().disabled).toBe(false);
      await act(async () => save().click());
      await vi.waitFor(() => expect(state.update).toHaveBeenCalledWith("company-1", { interactionResolverGovernance: {
        ask_user_questions: { defaultPolicy: "human_only" }, executiveProxy: {
          enabled: true, proxyAgentId: "producer", maxProxyAttempts: 2, autoHandleFailures: true,
          autoHandleBlocked: true, autoRouteL1Interactions: true, filterNonTopLevelUpdates: true,
        },
      } }));
    } finally { await close(); }
  });
  it("warns when a saved proxy is unavailable and permits disabling mode", async () => {
    state.company.interactionResolverGovernance.executiveProxy = { enabled: true, proxyAgentId: "deleted" };
    const { container, close } = await mount();
    try {
      const card = container.querySelector("#executive-proxy")!;
      expect(card.textContent).toContain("unavailable proxies fall back to the board");
      const save = () => [...card.querySelectorAll("button")].find(button => button.textContent === "Save proxy settings")!;
      expect(save().disabled).toBe(true);
      await act(async () => card.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
      await act(async () => save().click());
      await vi.waitFor(() => expect(state.update).toHaveBeenCalledWith("company-1", expect.objectContaining({ interactionResolverGovernance: expect.objectContaining({ executiveProxy: expect.objectContaining({ enabled: false }) }) })));
    } finally { await close(); }
  });
});
