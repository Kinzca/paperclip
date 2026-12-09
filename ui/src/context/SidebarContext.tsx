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
  // Chat rail stays compact until explicitly expanded.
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
  const [chatNav, setChatNav] = useState(() => localStorage.getItem("paperclip.chat-nav") ?? "rail");
  const collapsed = !isMobile && chatRoute && chatNav === "rail";
  const visible = !isMobile && chatRoute ? chatNav !== "hidden" : sidebarOpen;
  const toggleSidebar = useCallback(() => {
    if (!isMobile && chatRoute) setChatNav(value => value === "expanded" ? "rail" : value === "rail" ? "hidden" : "expanded");
    else setSidebarOpen(value => !value);
  }, [chatRoute, isMobile]);
  useEffect(() => { localStorage.setItem("paperclip.chat-nav", chatNav); }, [chatNav]);
  const [chatSidebarOpen, setChatSidebarOpen] = useState(() => localStorage.getItem("paperclip.chat-sidebar.open") !== "0");
  const toggleChatSidebar = useCallback(() => setChatSidebarOpen(value => !value), []);
  useEffect(() => { localStorage.setItem("paperclip.chat-sidebar.open", chatSidebarOpen ? "1" : "0"); }, [chatSidebarOpen]);
  useEffect(() => { if (!isMobile) localStorage.setItem("paperclip.sidebar.open", sidebarOpen ? "1" : "0"); }, [sidebarOpen, isMobile]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const target = event.target;
      if (event.defaultPrevented || event.repeat || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "b" || event.altKey || event.shiftKey) return;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]")) return;
      event.preventDefault();
      toggleSidebar();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [toggleSidebar]);
  const [routeRequestsCollapsed, setRouteRequestsCollapsed] = useState(false);
  const [forceCollapsed, setForceCollapsed] = useState(false);

  useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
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
      chatSidebarOpen,
      toggleChatSidebar,
      sidebarOpen: visible,
      setChatRoute,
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
