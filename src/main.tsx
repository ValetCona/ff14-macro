import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

// Search workers run a separate embedded bundle (see
// searchWorkerEntry.ts), never this one. The document guard stays
// as a safety net: if this code ever evaluates without a document,
// skip rendering instead of throwing.
if (typeof document !== "undefined") {
  const rootEl = document.getElementById("root");
  if (!rootEl) {
    throw new Error("missing root element");
  }

  // All data is local (localStorage via api.ts), so there is nothing
  // to refetch on focus and a failed read will not fix itself by
  // retrying.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { refetchOnWindowFocus: false, retry: false },
    },
  });

  createRoot(rootEl).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}
