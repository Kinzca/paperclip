import { useAppearance } from "./AppearanceContext";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

interface SidebarContextValue {
  setContextualRoute: (active: boolean) => void;
  contextualSidebarOpen: boolean;
  setChatRoute: (active: boolean) => void;
  // Desktop navigation visibility is persisted independently from chat navigation.
  sidebarOpen: boolean;
  chatSidebarOpen: boolean;
  toggleChatSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  isMobile: boolean;
  // Legacy width-collapse API. Full sidebar visibility is controlled above.
  collapsed: boolean;
  setCollapsed: (next: boolean) => void;
  toggleCollapsed: () => void;
  // Legacy lock remains disabled; Chat owns its independent navigation state.
  collapseLocked: boolean;
  // Legacy hover and focus peek state.
  peeking: boolean;
  setPeeking: (next: boolean) => void;
  // Legacy requests remain observable without affecting the global nav.
  forceCollapsed: boolean;
  setForceCollapsed: (next: boolean) => void;
  // Route-requested collapse retained for integration compatibility.
  routeRequestsCollapsed: boolean;
  setRouteRequestsCollapsed: (next: boolean) => void;
}

const SidebarContext = createContext<SidebarContextValue | null>(null);

const MOBILE_BREAKPOINT = 768;

export function SidebarProvider({ children }: { children: ReactNode }) {
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < MOBILE_BREAKPOINT);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= MOBILE_BREAKPOINT && localStorage.getItem("paperclip.sidebar.open") !== "0");

  const [chatRoute, setChatRoute] = useState(false);
  const [hasContextualRoute, setContextualRoute] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const { usesIconRail } = useAppearance();
  const collapsed = !isMobile && usesIconRail;
  const visible = collapsed || sidebarOpen;
  const [chatSidebarOpen, setChatSidebarOpen] = useState(() => localStorage.getItem("paperclip.chat-sidebar.open") !== "0");
  const toggleChatSidebar = useCallback(() => setChatSidebarOpen(value => !value), []);
  const contextualSidebarOpen = chatRoute ? chatSidebarOpen : drawerOpen;
  const toggleSidebar = useCallback(() => {
    if (!collapsed) setSidebarOpen(value => !value);
    else if (chatRoute) toggleChatSidebar();
    else if (hasContextualRoute) setDrawerOpen(value => !value);
  }, [collapsed, chatRoute, hasContextualRoute, toggleChatSidebar]);
  useEffect(() => { localStorage.setItem("paperclip.chat-sidebar.open", chatSidebarOpen ? "1" : "0"); }, [chatSidebarOpen]);
  useEffect(() => { if (!isMobile) localStorage.setItem("paperclip.sidebar.open", sidebarOpen ? "1" : "0"); }, [sidebarOpen, isMobile]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const target = event.target;
      if (event.defaultPrevented || event.repeat || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "b" || event.altKey || event.shiftKey) return;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]")) return;
      if (collapsed && !hasContextualRoute && !chatRoute) return;
      event.preventDefault();
      toggleSidebar();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [toggleSidebar, collapsed, hasContextualRoute, chatRoute]);
  const [routeRequestsCollapsed, setRouteRequestsCollapsed] = useState(false);
  const [forceCollapsed, setForceCollapsed] = useState(false);

  useEffect(() => {
    const mql = window.matchMedia?.(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    if (!mql) return;
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      setSidebarOpen(!e.matches && localStorage.getItem("paperclip.sidebar.open") !== "0");
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  // Keep legacy requests inert so other routes and plugins retain their layout.
  const collapseLocked = false;
  const peeking = false;
  const setCollapsed = useCallback((_next: boolean) => {}, []);
  const toggleCollapsed = useCallback(() => {}, []);
  const setPeeking = useCallback((_next: boolean) => {}, []);

  const value = useMemo<SidebarContextValue>(
    () => ({
      contextualSidebarOpen,
      chatSidebarOpen,
      toggleChatSidebar,
      sidebarOpen: visible,
      setChatRoute,
      setContextualRoute,
      setSidebarOpen,
      toggleSidebar,
      isMobile,
      collapsed,
      setCollapsed,
      toggleCollapsed,
      collapseLocked,
      peeking,
      setPeeking,
      forceCollapsed,
      setForceCollapsed,
      routeRequestsCollapsed,
      setRouteRequestsCollapsed,
    }),
    [
      contextualSidebarOpen,
      chatSidebarOpen,
      toggleChatSidebar,
      visible,
      setSidebarOpen,
      toggleSidebar,
      isMobile,
      collapsed,
      setCollapsed,
      toggleCollapsed,
      collapseLocked,
      peeking,
      setPeeking,
      forceCollapsed,
      setForceCollapsed,
      routeRequestsCollapsed,
      setRouteRequestsCollapsed,
    ],
  );

  return <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>;
}

export function useSidebar() {
  const ctx = useContext(SidebarContext);
  if (!ctx) {
    throw new Error("useSidebar must be used within SidebarProvider");
  }
  return ctx;
}
