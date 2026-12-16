import type { QueryClient } from "@tanstack/react-query";

import type { AuthState } from "@/auth/auth-context";

export interface RouterContext {
  auth: AuthState;
  queryClient: QueryClient;
}
