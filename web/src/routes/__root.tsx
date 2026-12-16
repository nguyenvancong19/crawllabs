import { Outlet, createRootRouteWithContext } from "@tanstack/react-router";

import { NotFoundPage } from "@/components/common/NotFoundPage";

import type { RouterContext } from "@/app/router-context";
import { Toaster } from "@/components/ui/sonner";

export const Route = createRootRouteWithContext<RouterContext>()({
  notFoundComponent: NotFoundPage,
  component: () => (
    <>
      <Outlet />
      <Toaster position="top-right" richColors closeButton />
    </>
  ),
});
