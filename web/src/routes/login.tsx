import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { z } from "zod";

import { LoginPage } from "@/auth/LoginPage";
import { safeRedirect } from "@/auth/safe-redirect";

export const Route = createFileRoute("/login")({
  validateSearch: z.object({ redirect: z.string().optional() }),
  beforeLoad: ({ context, search }) => {
    if (context.auth.status === "authenticated") throw redirect({ to: safeRedirect(search.redirect) });
  },
  component: LoginRoute,
});

function LoginRoute() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  return <LoginPage onSuccess={() => void navigate({ to: safeRedirect(search.redirect) })} />;
}
