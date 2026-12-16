import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";

import type { Role, UserOut } from "@/api/types";
import { AuthContext, type AuthState } from "@/auth/auth-context";
import { tokenStore } from "@/auth/token-store";
import { tokenFor, USERS } from "@/mocks/fixtures";
import { routeTree } from "@/routeTree.gen";

function userWithRole(role: Role): UserOut {
  const user = Object.values(USERS).find((u) => u.role === role);
  if (!user) throw new Error(`No fixture user with role ${role}`);
  return user;
}

/**
 * Render the real route tree at `path` as an authenticated user. The mock bearer token is set so
 * MSW handlers can enforce roles just like the API.
 */
export function renderApp(path: string, { role = "operator" as Role } = {}) {
  return renderTree(path, role);
}

/** Exercise standalone components that are no longer mounted on any application route. */
export function renderComponent(component: () => React.JSX.Element | null) {
  return renderTree("/", "admin", component);
}

function renderTree(path: string, role: Role, component?: () => React.JSX.Element | null) {
  const user = userWithRole(role);
  tokenStore.setFromResponse(tokenFor(user));
  const auth: AuthState = { status: "authenticated", user, login: async () => undefined, logout: async () => undefined };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const router = createRouter({
    routeTree: component ? createRootRoute({ component }) : routeTree,
    context: { auth, queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={auth}>
        <RouterProvider router={router} context={{ auth, queryClient }} />
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
  return { ...view, router, queryClient, user };
}
