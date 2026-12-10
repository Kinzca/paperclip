import { type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SidebarNavExpandedProvider } from "./SidebarNavItem";

/**
 * Content adapter for a contextual sidebar. Depending on the route, Layout
 * either places it inside the primary SidebarShell or mounts it as an adjacent
 * secondary rail.
 */
export function SecondarySidebar({
  children,
  className,
  collapsed,
}: {
  children: ReactNode;
  className?: string;
  collapsed?: boolean;
}) {
  return (
    <div
      data-secondary-sidebar=""
      data-collapsed={collapsed}
      aria-hidden={collapsed || undefined}
      inert={collapsed}
      className={cn(
        "h-full w-full min-w-0 overflow-hidden",
        className,
  collapsed,
      )}
    >
      <SidebarNavExpandedProvider>
        {collapsed === undefined ? children : <div className="secondary-sidebar-content h-full">{children}</div>}
      </SidebarNavExpandedProvider>
    </div>
  );
}
