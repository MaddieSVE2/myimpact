import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Eye } from "lucide-react";
import { reloadWhenViewChangesElsewhere, stopOrgView, useViewedOrg } from "@/lib/view-as-org";

/** Shown on every page while a super user is looking inside an organisation. */
export function ViewingOrgBanner() {
  const org = useViewedOrg();
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(reloadWhenViewChangesElsewhere, []);

  if (!org) return null;

  async function stop() {
    setStopping(true);
    setError(null);
    try {
      await stopOrgView();
    } catch {
      setError("Could not stop viewing. Please try again.");
      setStopping(false);
    }
  }

  return (
    <div
      role="status"
      className="sticky top-20 lg:top-0 z-40 w-full border-b border-amber-300 bg-amber-100 text-amber-950"
      data-testid="viewing-org-banner"
    >
      <div className="max-w-7xl mx-auto px-4 py-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <p className="flex items-center gap-2 min-w-0">
          <Eye className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>
            Viewing <strong>{org.name}</strong>. View only, and not shown to the organisation.
          </span>
        </p>
        <div className="ml-auto flex items-center gap-4">
          {error && <span role="alert" className="text-xs font-semibold text-red-800">{error}</span>}
          <Link href="/admin" className="text-xs font-semibold underline">Switch organisation</Link>
          <button
            type="button"
            onClick={() => void stop()}
            disabled={stopping}
            className="rounded-md bg-amber-950 px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
            data-testid="button-stop-viewing-org"
          >
            {stopping ? "Stopping…" : "Stop viewing"}
          </button>
        </div>
      </div>
    </div>
  );
}
