import { type Context } from "./context";
import { jsx, type JSX } from "./jsx-runtime";
import { signal, type ReadonlySignal } from "./signal";

export interface RouteDefinition {
  path: string;
  component: (props: { params: Record<string, string> }, ctx: Context) => JSX.Element;
}

export interface RouterProps {
  routes: RouteDefinition[];
  fallback?: (props: { path: string }, ctx: Context) => JSX.Element;
  mode?: "hash" | "memory";
}

export interface RouterInstance {
  readonly currentRoute: ReadonlySignal<string>;
  navigate(path: string, options?: { mode?: "hash" | "memory" }): void;
  Router(props: RouterProps, ctx: Context): JSX.Element;
}

function normalizePath(raw: string): string {
  const cleaned = raw.replace(/^#/, "").trim();
  if (!cleaned || cleaned === "/") {
    return "/";
  }
  return cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
}

function readHashPath(): string {
  if (typeof window === "undefined") {
    return "/";
  }
  return normalizePath(window.location.hash || "/");
}

export function matchRoute(
  pattern: string,
  path: string,
): Record<string, string> | null {
  const cleanPath = normalizePath(path).split("?")[0];
  const cleanPattern = pattern === "*" ? "*" : normalizePath(pattern);
  if (cleanPattern === "*") {
    return {};
  }
  const patParts = cleanPattern.split("/").filter(Boolean);
  const pathParts = cleanPath.split("/").filter(Boolean);
  if (patParts.length !== pathParts.length) {
    return null;
  }
  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i += 1) {
    const seg = patParts[i];
    if (seg.startsWith(":")) {
      try {
        params[seg.slice(1)] = decodeURIComponent(pathParts[i]);
      } catch {
        return null;
      }
    } else if (seg !== pathParts[i]) {
      return null;
    }
  }
  return params;
}

export function createRouter(options?: {
  mode?: "hash" | "memory";
  initialPath?: string;
}): RouterInstance {
  let activeMode: "hash" | "memory" = options?.mode ?? "hash";
  const initial =
    options?.initialPath !== undefined
      ? normalizePath(options.initialPath)
      : activeMode === "hash"
        ? readHashPath()
        : "/";
  const routeSignal = signal<string>(initial);

  function navigate(path: string, navOpts?: { mode?: "hash" | "memory" }): void {
    const next = normalizePath(path);
    const mode = navOpts?.mode ?? activeMode;
    if (mode === "hash" && typeof window !== "undefined") {
      const targetHash = `#${next}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
      // Read back browser-encoded hash so hashchange won't trigger a duplicate mount.
      routeSignal.set(readHashPath());
      return;
    }
    routeSignal.set(next);
  }

  function Router(props: RouterProps, ctx: Context): JSX.Element {
    const mode = props.mode ?? activeMode;
    activeMode = mode;

    if (mode === "hash" && typeof window !== "undefined") {
      routeSignal.set(readHashPath());
      const onHashChange = () => {
        routeSignal.set(readHashPath());
      };
      window.addEventListener("hashchange", onHashChange);
      ctx.defer(() => window.removeEventListener("hashchange", onHashChange));
    }

    return jsx("div", {
      "data-router": mode,
      children: () => {
        const path = routeSignal.get();
        for (let i = 0; i < props.routes.length; i += 1) {
          const route = props.routes[i];
          const params = matchRoute(route.path, path);
          if (params !== null) {
            return jsx(route.component, { params });
          }
        }
        return props.fallback ? jsx(props.fallback, { path }) : null;
      },
    });
  }

  return {
    currentRoute: routeSignal,
    navigate,
    Router,
  };
}

const defaultRouter = createRouter({ mode: "hash" });

export const currentRoute: ReadonlySignal<string> = defaultRouter.currentRoute;
export const navigate = defaultRouter.navigate;
export const Router = defaultRouter.Router;
