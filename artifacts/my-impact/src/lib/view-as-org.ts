/**
 * A super user looking inside an organisation (api-server lib/viewAsOrg.ts).
 * While a view is open, /api/org/my answers as that organisation with
 * `viewOnly: true`, so the organisation pages show it as its managers see it.
 */
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth-context";
import { apiJson, BASE } from "@/lib/api";

/** Written when a view starts or ends, so other open tabs reload with it. */
const CHANGED_KEY = "mi-view-org-changed";

/** The organisation being viewed, or null. Shares the app's "my-org" query. */
export function useViewedOrg(): { id: string; name: string } | null {
  const { isLoggedIn } = useAuth();
  const { data } = useQuery<{ org: { id: string; name: string; viewOnly?: boolean } | null }>({
    queryKey: ["my-org"],
    enabled: isLoggedIn,
    queryFn: () => apiJson("/api/org/my", { errorMessage: "Failed to load" }),
    staleTime: 60_000,
  });
  return data?.org?.viewOnly ? data.org : null;
}

// A full page load, not a route change: it drops every figure already loaded
// for the previous organisation.
function reloadAt(path: string) {
  try {
    localStorage.setItem(CHANGED_KEY, String(Date.now()));
  } catch {
    // Storage blocked: other tabs keep what they show until refreshed.
  }
  window.location.assign(`${BASE}${path}`);
}

export async function startOrgView(orgId: string): Promise<void> {
  await apiJson("/api/admin/view-org", { method: "POST", json: { orgId } });
  reloadAt("/org/dashboard");
}

export async function stopOrgView(): Promise<void> {
  await apiJson("/api/admin/view-org", { method: "DELETE" });
  reloadAt("/admin");
}

/** Reloads this tab when a view starts or ends in another one. Returns the clean-up. */
export function reloadWhenViewChangesElsewhere(): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === CHANGED_KEY) window.location.reload();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
