import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Film, ArrowRight, X } from "lucide-react";
import { SECTION_MAX_WIDTH } from "@/lib/layout";
import { useAuth } from "@/lib/auth-context";
import { track, ANALYTICS_EVENTS } from "@/lib/analytics";
import {
  isRecapPromoActive,
  isRecapPromoDismissed,
  dismissRecapPromo,
} from "@/lib/recap-utils";

const PROMO_YEAR = 2026;

export default function RecapPromoNotice() {
  const { isLoggedIn } = useAuth();
  const [active, setActive] = useState(() => isRecapPromoActive());
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setActive(isRecapPromoActive());
    if (isRecapPromoDismissed()) {
      setDismissed(true);
    }
  }, []);

  if (!active || dismissed) return null;

  const handleDismiss = () => {
    dismissRecapPromo();
    setDismissed(true);
  };

  const href = isLoggedIn ? `/recap?year=${PROMO_YEAR}` : "/login";
  const ctaLabel = isLoggedIn ? `View my ${PROMO_YEAR} recap` : "Sign in for your recap";

  return (
    <aside
      aria-label={`${PROMO_YEAR} social impact recap notice`}
      data-testid="recap-promo-notice"
      style={{
        background: "linear-gradient(90deg, #162834 0%, #1f394a 65%, #2b3f4e 100%)",
        borderBottom: "1px solid rgba(255,255,255,0.14)",
        color: "#ffffff",
      }}
    >
      <div
        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4 py-3"
        style={{
          maxWidth: SECTION_MAX_WIDTH,
          margin: "0 auto",
          paddingLeft: "5%",
          paddingRight: "5%",
        }}
      >
        <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
          <div
            className="flex-shrink-0 w-9 h-9 rounded-full flex items-center justify-center mt-0.5 sm:mt-0"
            style={{
              background: "rgba(232,98,42,0.22)",
              border: "1px solid rgba(232,98,42,0.5)",
            }}
            aria-hidden="true"
          >
            <Film className="w-4 h-4 text-[#ff9366]" />
          </div>
          <p className="text-sm text-white leading-snug m-0 flex-1 min-w-0">
            <strong className="font-bold text-white">
              Your {PROMO_YEAR} year in social impact is ready.
            </strong>{" "}
            <span className="text-white/85">
              {isLoggedIn
                ? "Export a shareable video with music for LinkedIn, Stories or WhatsApp."
                : "Sign in to turn your activity into a shareable video for LinkedIn or Stories."}
            </span>
          </p>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss recap notice"
            className="sm:hidden flex-shrink-0 p-1.5 rounded-full text-white/80 hover:text-white hover:bg-white/10 transition-colors"
            data-testid="recap-promo-dismiss-mobile"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0 pl-12 sm:pl-0">
          <Link
            href={href}
            onClick={() =>
              track(ANALYTICS_EVENTS.RECAP_PROMO_CLICKED, {
                year: PROMO_YEAR,
                signed_in: isLoggedIn,
              })
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-bold transition-colors"
            style={{
              background: "#ffffff",
              color: "#1a2e3a",
            }}
            data-testid="recap-promo-cta"
          >
            {ctaLabel}
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss recap notice"
            className="hidden sm:inline-flex p-1.5 rounded-full text-white/80 hover:text-white hover:bg-white/10 transition-colors"
            data-testid="recap-promo-dismiss"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </aside>
  );
}
