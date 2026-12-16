import { createFileRoute, redirect } from "@tanstack/react-router";

import { adminPaths } from "@/app/navigation";
import { AppShell } from "@/app/AppShell";

export const Route = createFileRoute("/_auth")({
  beforeLoad: ({ context, location }) => {
    if (context.auth.status !== "authenticated") {
      throw redirect({ to: "/login", search: { redirect: location.href } });
    }
    if (context.auth.user?.role === "admin" && !adminPaths.has(location.pathname)
        && !(/^\/human-tasks\/\d+\/session$/.test(location.pathname) && new URLSearchParams(location.searchStr).get("from") === "profiles")) {
      throw redirect({ to: "/configs" });
    }
  },
  component: AppShell,
});
