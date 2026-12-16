import { Outlet } from "@tanstack/react-router";

import { useHasRole } from "@/auth/RequireRole";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { useRunEvents } from "@/features/events/useRunEvents";

import { AppSidebar } from "./AppSidebar";
import { Topbar } from "./Topbar";

/** App-wide live events for operators: new human tasks are toasted wherever the user is. */
function GlobalEvents() {
  useRunEvents({ enabled: useHasRole("admin") });
  return null;
}

export function AppShell() {
  return (
    <SidebarProvider>
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-card focus:px-3 focus:py-2">
        Bỏ qua điều hướng
      </a>
      <GlobalEvents />
      <AppSidebar />
      <SidebarInset className="min-w-0">
        <Topbar />
        <main id="main-content" className="mx-auto w-full min-w-0 max-w-[var(--content-max)] flex-1 p-[var(--space-page)]">
          <Outlet />
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}
