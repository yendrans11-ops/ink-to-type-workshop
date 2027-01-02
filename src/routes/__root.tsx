import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { AppHeader } from "@/components/typecraft/AppHeader";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider } from "@/lib/auth/auth-context";
import { finishProjectHydration, flushProjectWrite, useProject } from "@/lib/typecraft/store";
import { Button } from "@/components/ui/button";
import { isModuleLoadError, moduleRecoveryUrl, reserveModuleReload } from "@/lib/moduleRecovery";

async function reloadFreshDocument() {
  // Never discard a drawing if its pending save fails.
  try {
    await flushProjectWrite();
    window.location.replace(moduleRecoveryUrl(window.location.href));
  } catch (error) {
    console.error("Could not save the project before page recovery", error);
  }
}

function recoverModuleLoad(error: unknown) {
  if (!isModuleLoadError(error) || !navigator.onLine) return;
  try {
    if (reserveModuleReload(error, window.sessionStorage)) void reloadFreshDocument();
  } catch {
    // Keep manual recovery available when Safari blocks session storage.
  }
}

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
    // Wait for connectivity before spending the single automatic retry. A fresh
    // document also bypasses an outdated cached HTML entry on iPad Safari.
    const recover = () => {
      recoverModuleLoad(error);
    };
    recover();
    window.addEventListener("online", recover);
    return () => window.removeEventListener("online", recover);
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button
            onClick={() => {
              if (isModuleLoadError(error)) {
                void reloadFreshDocument();
              } else {
                void router.invalidate();
                reset();
              }
            }}
          >
            Try again
          </Button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    // Replace these placeholders with the app's name and description when first building the app.
    // Each content route, / included, must still set its own head(). Never add og:image or
    // twitter:image here: every page without its own would inherit the root's preview image.
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" },
      { name: "theme-color", content: "#f6f2ea" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { name: "apple-mobile-web-app-title", content: "TypeCraft" },
      { name: "application-name", content: "TypeCraft" },
      { name: "mobile-web-app-capable", content: "yes" },
      { title: "TypeCraft — Turn handwriting into a font" },
      { name: "description", content: "Turn your handwriting into an installable TTF or OTF font, entirely in the browser." },
      { property: "og:title", content: "TypeCraft — Turn handwriting into a font" },
      { property: "og:description", content: "Turn your handwriting into an installable TTF or OTF font, entirely in the browser." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "manifest", href: "/manifest.json" },
      { rel: "apple-touch-icon", href: "/favicon.ico" },
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "icon", href: "/favicon.ico", type: "image/x-icon" },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&family=Instrument+Serif&family=Mukta+Malar:wght@400;600&family=Noto+Sans+Tamil:wght@400;600&family=Caveat:wght@600&family=Kavivanar&display=swap",
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  useEffect(() => {
    // Project data lives in IndexedDB; load it after hydration so SSR markup stays deterministic.
    void Promise.resolve(useProject.persist.rehydrate()).finally(finishProjectHydration);
    // iPad Safari may discard a backgrounded tab: save pending edits as soon as the app is hidden.
    const save = () => document.visibilityState === "hidden" && void flushProjectWrite();
    document.addEventListener("visibilitychange", save);
    window.addEventListener("pagehide", save);
    // Some lazy-import rejections escape the route boundary entirely. Recover
    // those too, using the same persisted retry limit and save-before-reload.
    let pendingImportError: unknown;
    const onFailure = (error: unknown) => {
      if (!isModuleLoadError(error)) return;
      pendingImportError = error;
      recoverModuleLoad(error);
    };
    const onRejection = (event: PromiseRejectionEvent) => onFailure(event.reason);
    const onError = (event: ErrorEvent) => onFailure(event.error ?? event.message);
    const onOnline = () => recoverModuleLoad(pendingImportError);
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("error", onError);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", save);
      window.removeEventListener("pagehide", save);
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onError);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <div className="flex h-dvh w-screen flex-col overflow-hidden bg-background select-none">
          <AppHeader className="flex-none" />
          {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
          <main className="relative flex-1 min-h-0 w-full overflow-hidden">
            <Outlet />
          </main>
        </div>
        <Toaster position="bottom-center" />
      </AuthProvider>
    </QueryClientProvider>
  );
}
