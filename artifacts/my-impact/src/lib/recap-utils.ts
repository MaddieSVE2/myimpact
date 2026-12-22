const STORAGE_PREFIX = "mi-recap-viewed-";
const PROMO_DISMISSED_KEY = "mi-recap-promo-2026-dismissed";
const RECAP_WINDOW_START_MONTH = 10;
const RECAP_WINDOW_START_DAY = 15;
const RECAP_WINDOW_END_MONTH = 0;
const RECAP_WINDOW_END_DAY = 31;

// Temporary 2026 recap promotion: shown through 4 January 2027 (GMT/UTC),
// then automatically hidden from 5 January 2027 00:00:00 UTC.
export const RECAP_PROMO_END_UTC_MS = Date.UTC(2027, 0, 5, 0, 0, 0);

export function isRecapPromoActive(now: Date = new Date()): boolean {
  return now.getTime() < RECAP_PROMO_END_UTC_MS;
}

export function isRecapPromoDismissed(): boolean {
  try {
    return localStorage.getItem(PROMO_DISMISSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function dismissRecapPromo(): void {
  try {
    localStorage.setItem(PROMO_DISMISSED_KEY, "true");
  } catch {}
}

export function getRecapYear(now: Date = new Date()): number {
  const month = now.getMonth();
  return month === 0 ? now.getFullYear() - 1 : now.getFullYear();
}

export function isInRecapWindow(now: Date = new Date()): boolean {
  const month = now.getMonth();
  const day = now.getDate();
  if (month === RECAP_WINDOW_START_MONTH && day >= RECAP_WINDOW_START_DAY) return true;
  if (month === 11) return true;
  if (month === RECAP_WINDOW_END_MONTH && day <= RECAP_WINDOW_END_DAY) return true;
  return false;
}

export function isRecapViewed(year: number): boolean {
  try {
    return localStorage.getItem(STORAGE_PREFIX + year) === "true";
  } catch {
    return false;
  }
}

export function markRecapViewed(year: number): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + year, "true");
  } catch {}
}

export function clearRecapViewed(year: number): void {
  try {
    localStorage.removeItem(STORAGE_PREFIX + year);
  } catch {}
}

const VALUE_PREF_KEY = "mi-recap-show-money";
const JOURNAL_PREF_KEY = "mi-recap-show-journal";

export function getShowMoneyPref(): boolean {
  try {
    const stored = localStorage.getItem(VALUE_PREF_KEY);
    if (stored === "false") return false;
  } catch {}
  return true;
}

export function setShowMoneyPref(value: boolean): void {
  try {
    localStorage.setItem(VALUE_PREF_KEY, String(value));
  } catch {}
}

export function getShowJournalPref(): boolean {
  try {
    const stored = localStorage.getItem(JOURNAL_PREF_KEY);
    if (stored === "false") return false;
  } catch {}
  return true;
}

export function setShowJournalPref(value: boolean): void {
  try {
    localStorage.setItem(JOURNAL_PREF_KEY, String(value));
  } catch {}
}

/**
 * Formats the supporting scale metric for the standout activity on the recap
 * slide and video. For activities valued by a non-hour unit (e.g. people
 * helped, trees planted, households), shows the quantity and unit instead of
 * juxtaposing a per-person annual value against a small hour count.
 */
export function formatTopActivityMetric(a: {
  hours: number;
  quantity?: number | null;
  unit?: string | null;
  unitLabel?: string | null;
}): string {
  const fmt = (n: number) =>
    Number.isInteger(n) ? n.toLocaleString("en-GB") : n.toLocaleString("en-GB", { maximumFractionDigits: 1 });

  const qty = typeof a.quantity === "number" && a.quantity > 0 ? a.quantity : 0;
  const unit = a.unit && a.unit !== "hour" ? a.unit : null;

  if (qty > 0 && unit) {
    const rawLabel = (a.unitLabel || unit.replace(/_/g, " "))
      .replace(/\s+per\s+year$/i, "")
      .trim()
      .toLowerCase();

    if (qty === 1) {
      const singular = singulariseUnitLabel(rawLabel);
      return `1 ${singular}`;
    }
    return `${fmt(qty)} ${rawLabel}`;
  }

  return `${fmt(a.hours)} ${a.hours === 1 ? "hour" : "hours"}`;
}

function singulariseUnitLabel(label: string): string {
  if (label === "people") return "person";
  if (label.startsWith("people ")) return `person ${label.slice("people ".length)}`;
  if (label === "young people") return "young person";
  if (label === "children") return "child";
  if (label.startsWith("bins ")) return `bin ${label.slice("bins ".length)}`;
  if (label.endsWith("s") && !label.endsWith("ss")) return label.slice(0, -1);
  return label;
}
