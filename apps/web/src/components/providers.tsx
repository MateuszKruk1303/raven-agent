"use client";

import { Toaster } from "@raven-agent/ui/components/sonner";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { useEffect } from "react";

import { queryClient } from "@/utils/trpc";

import { ThemeProvider } from "./theme-provider";

// Suppress next-themes React 19 script tag warning — the script executes correctly
// via SSR/HTML injection; React 19 just warns about <script> in the component tree.
// Remove once next-themes ships a React 19-compatible release.
function useSuppressNextThemesWarning() {
  useEffect(() => {
    const original = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      if (
        typeof args[0] === "string" &&
        args[0].includes("Encountered a script tag while rendering React component")
      ) return;
      original(...args);
    };
    return () => { console.error = original; };
  }, []);
}

export default function Providers({ children }: { children: React.ReactNode }) {
  useSuppressNextThemesWarning();
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={queryClient}>
        {children}
        <ReactQueryDevtools />
      </QueryClientProvider>
      <Toaster richColors />
    </ThemeProvider>
  );
}
