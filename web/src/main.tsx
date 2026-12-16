import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";

import { ApiError } from "@/api/problem";
import { useAuth } from "@/auth/auth-context";
import { AuthProvider } from "@/auth/AuthProvider";
import { Spinner } from "@/components/ui/spinner";

import { routeTree } from "./routeTree.gen";
import "./styles/globals.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
    },
  },
});

const router = createRouter({
  routeTree,
  context: { auth: undefined!, queryClient },
  defaultPreload: "intent",
  scrollRestoration: true,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

function App() {
  const auth = useAuth();
  useEffect(() => {
    // Re-run route guards when the user logs in/out; skip while the session is still being restored,
    // because the router has no auth context yet.
    if (auth.status !== "loading") void router.invalidate();
  }, [auth.status]);
  if (auth.status === "loading") {
    return (
      <div role="status" className="grid min-h-svh place-items-center">
        <Spinner className="size-6" />
        <span className="sr-only">Đang khôi phục phiên đăng nhập</span>
      </div>
    );
  }
  return <RouterProvider router={router} context={{ auth, queryClient }} />;
}

async function enableMocks(): Promise<void> {
  if (import.meta.env.DEV && import.meta.env.VITE_USE_MOCKS === "1") {
    const { worker } = await import("./mocks/browser");
    await worker.start({ onUnhandledFrame: "bypass" });
  }
}

void enableMocks().then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
});
