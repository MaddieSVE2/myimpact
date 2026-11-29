import { useState, useRef, useEffect, useMemo, type ReactNode } from "react";
import {
  useUpdateImpactRecord, useDeleteImpactRecord, useDeleteAllImpactRecords,
  useGetAnnualRecap, getGetAnnualRecapQueryKey,
} from "@workspace/api-client-react";
import type { ImpactResult, SelectedActivity, SavedImpact } from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth-context";
import { formatCurrency } from "@/lib/utils";
import { ReportActions } from "@/components/results/ReportActions";
import { useYearResult, yearReportCopy } from "@/lib/year-report";
import { motion, AnimatePresence } from "framer-motion";
import {
  Calendar, TrendingUp, ArrowRight, ChevronDown, ChevronUp,
  HandCoins, UserPlus, Trophy, Clock, FileText, Pencil, Trash2, Check, X, AlertTriangle, ExternalLink, Sparkles, Camera, BadgeCheck, ShieldX, Info,
  MapPin, Building2,
} from "lucide-react";
import { calcResultBreakdown, detectInflatedDonations, repairLocalInflatedDonations } from "@/lib/formula";
import { Link, useLocation } from "wouter";
import { useToast } from "@/hooks/use-toast";
import Attachments from "@/components/Attachments";
import { useWizard, type HistoryRecord } from "@/lib/wizard-context";
import { useMyOrg } from "@/lib/org-export";
import { SHAREABLE_RECORDS_KEY, useShareableRecords } from "@/lib/shareable-records";
import { joinedGroups, useMyGroups } from "@/lib/org-groups";
import { RecordGroupControl } from "@/components/org/RecordGroupControl";
import { QuickLog } from "@/components/QuickLog";
import StreakChip from "@/components/StreakChip";
import { TagEditor } from "@/components/TagEditor";
import { SearchTagFilter } from "@/components/SearchTagFilter";
import { useUrlFilters } from "@/lib/useUrlFilters";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid,
  Tooltip as RechartsTooltip, ResponsiveContainer,
} from "recharts";
import { BASE, apiJson } from "@/lib/api";
import { useCursorFeed, LoadMoreRecords } from "@/lib/use-cursor-feed";
import { useImpactHistorySummary } from "@/lib/impact-history-summary";

const LOCAL_HISTORY_KEY = "mi_local_history";

function getLocalHistory(): LocalRecord[] {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_HISTORY_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveLocalHistory(records: LocalRecord[]) {
  localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(records));
}

// Hours a manager approved are locked; the server says the same.
function approvedHoursText(orgName: string): string {
  return `${orgName} approved these hours, so they can't be changed. To correct them, delete this entry and log it again.`;
}

interface LocalRecord {
  id: string;
  name: string;
  period: string | null;
  createdAt: string;
  impactResult: ImpactResult;
  activities: SelectedActivity[];
  region?: string | null;
  outwardCode?: string | null;
  lat?: number | null;
  lng?: number | null;
  tags?: string[];
}

type AnyRecord = LocalRecord | SavedImpact;

type Breakdown = {
  activityId: string;
  activityName: string;
  category: string;
  proxy: string;
  proxyYear: string;
  sdg: string;
  sdgColor: string;
  impactValue: number;
  hours: number;
  quantity?: number;
  valuePerUnit?: number;
  unit?: string;
  unitLabel?: string;
};

// Small "?"-style toggle that reveals the proxy citation for one activity
// without cluttering the breakdown list. Click (or keyboard-activate) to
// show/hide; kept as plain state so it also works on touch devices where
// hover tooltips don't.
function BreakdownRow({ b }: { b: Breakdown }) {
  const [showProxy, setShowProxy] = useState(false);
  const formula = calcResultBreakdown(b);
  const hasProxy = !!b.proxy;
  return (
    <div className="px-4 py-3">
      <div className="flex items-center gap-3">
        <div
          className="w-0.5 self-stretch rounded-full shrink-0"
          style={{ backgroundColor: b.sdgColor || "#7E8FAD", minHeight: 20 }}
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <p className="text-xs font-medium text-foreground leading-snug truncate">{b.activityName}</p>
            {hasProxy && (
              <button
                type="button"
                onClick={() => setShowProxy(s => !s)}
                aria-expanded={showProxy}
                aria-label={showProxy ? "Hide proxy citation" : "Show proxy citation"}
                className="shrink-0 text-muted-foreground/60 hover:text-muted-foreground transition-colors"
              >
                <Info className="w-3 h-3" aria-hidden="true" />
              </button>
            )}
          </div>
          {formula ? (
            <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug tabular-nums font-medium">
              {formula}
            </p>
          ) : null}
          <div className="flex items-center gap-2 mt-0.5">
            <span className="text-[10px] text-muted-foreground">{b.category}</span>
            {!formula && b.hours > 0 && (
              <>
                <span className="text-[10px] text-muted-foreground/40">·</span>
                <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
                  <Clock className="w-2.5 h-2.5" aria-hidden="true" /> {b.hours} hrs
                </span>
              </>
            )}
          </div>
        </div>
        <p className="text-xs font-bold shrink-0" style={{ color: "var(--brand-orange-bright)" }}>
          {formatCurrency(b.impactValue)}
        </p>
      </div>
      {showProxy && hasProxy && (
        <div className="mt-2 ml-3.5 px-3 py-2 rounded-md bg-muted/20 border border-border">
          <p className="text-[11px] text-muted-foreground leading-snug">
            <span className="font-medium text-foreground/70">Proxy: </span>
            {b.proxy}
            {b.proxyYear && <span className="text-muted-foreground/60"> ({b.proxyYear})</span>}
          </p>
        </div>
      )}
    </div>
  );
}

function RecordDetail({ result, recordId, hasDonations }: { result: any; recordId?: number; hasDonations?: boolean }) {
  if (!result) {
    return (
      <div className="border-t border-border px-4 py-3 text-sm text-muted-foreground">
        No detail available for this record.
      </div>
    );
  }
  const breakdowns: Breakdown[] = result.activityBreakdowns ?? [];

  const metrics = [
    { label: "Direct impact", value: result.impactValue, icon: TrendingUp, colour: "var(--brand-orange-bright)" },
    { label: "Contribution", value: result.contributionValue, icon: UserPlus, colour: "#3b82f6" },
    { label: "Donations", value: result.donationsValue, icon: HandCoins, colour: "#22c55e" },
    { label: "Personal dev", value: result.personalDevelopmentValue, icon: Trophy, colour: "#f59e0b" },
  ];

  return (
    <div className="border-t border-border">
      <div className="grid grid-cols-4 divide-x divide-border border-b border-border">
        {metrics.map(m => (
          <div key={m.label} className="px-3 py-2.5 flex flex-col gap-0.5">
            <m.icon className="w-3 h-3 mb-0.5" style={{ color: m.colour }} />
            <p className="text-[10px] text-muted-foreground leading-none">{m.label}</p>
            <p className="text-xs font-bold text-foreground">{formatCurrency(m.value)}</p>
          </div>
        ))}
      </div>

      {breakdowns.length > 0 ? (
        <div className="divide-y divide-border">
          {breakdowns.map(b => (
            <BreakdownRow key={b.activityId} b={b} />
          ))}
        </div>
      ) : (
        <p className="px-4 py-3 text-xs text-muted-foreground italic">No activity breakdown recorded.</p>
      )}

      {breakdowns.length > 0 && (
        <div className="px-4 py-2.5 border-t border-border">
          <Link href="/methodology" className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline">
            <Info className="w-3 h-3" aria-hidden="true" /> Learn about our methodology →
          </Link>
        </div>
      )}

      <div className="flex items-center justify-between px-4 py-3 bg-muted/10 border-t border-border">
        <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <Clock className="w-3 h-3" aria-hidden="true" />
          {Math.round(result.totalHours)} volunteer hours total
        </div>
        <p className="text-xs font-bold text-foreground">{formatCurrency(result.totalValue)} total value</p>
      </div>

      {recordId != null && (
        <div className="px-4 py-3 border-t border-border">
          <Attachments
            recordId={recordId}
            allowReceipt={!!hasDonations}
            label="Photos & receipts"
          />
        </div>
      )}
    </div>
  );
}

export default function History() {
  const { user } = useAuth();
  const isAuthenticated = !!user?.id;
  const gamificationEnabled = user?.gamificationEnabled ?? true;
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const { loadFromRecord, loadRecordForEdit } = useWizard();

  const { filters, setSearch, toggleTag, clearAll } = useUrlFilters();
  const currentYear = new Date().getUTCFullYear();
  // The dashboard always shows totals for one calendar year. The picker
  // defaults to the current year and persists the user's last choice in
  // localStorage so a returning user lands back where they were.
  const [selectedYear, setSelectedYear] = useState<number>(() => {
    const stored = typeof window !== "undefined" ? window.localStorage.getItem("mi_history_year") : null;
    const parsed = stored ? parseInt(stored, 10) : NaN;
    return !isNaN(parsed) && parsed >= 2000 && parsed <= 2100 ? parsed : currentYear;
  });
  useEffect(() => {
    try { window.localStorage.setItem("mi_history_year", String(selectedYear)); } catch { /* ignore */ }
  }, [selectedYear]);

  // Available years come from the API once we know the user has any data;
  // we always include the current year in the dropdown so freshly-signed-up
  // users still see something they can switch between as they log entries.
  const { data: yearsData } = useQuery<{ years: { year: number; entryCount: number }[]; currentYear: number }>({
    queryKey: ["impact-years", user?.id ?? ""],
    enabled: isAuthenticated,
    queryFn: async () => {
      return apiJson(`/api/impact/years`, { errorMessage: "Failed to load years" });
    },
  });
  // Year-over-year comparison for the currently-selected year. The endpoint
  // already handles the "compare to same point in prior year" math so the UI
  // can stay focused on presentation.
  type YoYData = {
    selectedYear: number;
    priorYear: number;
    isCurrentYear: boolean;
    cutoffDate: string;
    priorCutoffDate: string;
    selectedTotal: number;
    selectedCount: number;
    priorPeriodTotal: number;
    priorPeriodCount: number;
    priorYearTotal: number;
    priorYearCount: number;
    hasPriorData: boolean;
  };
  const { data: yoyData } = useQuery<YoYData>({
    queryKey: ["impact-yoy", user?.id ?? "", selectedYear],
    enabled: isAuthenticated,
    queryFn: async () => {
      return apiJson(`/api/impact/yoy?year=${selectedYear}`, { errorMessage: "Failed to load year-over-year data" });
    },
  });

  // Reconciled annual total for the selected year — the same server figure
  // the Results page hero uses (de-duplicates estimate-vs-actual overlaps
  // and report-share copies), so both pages always agree.
  const recapQuery = useGetAnnualRecap(selectedYear, {
    query: { queryKey: getGetAnnualRecapQueryKey(selectedYear), enabled: isAuthenticated },
  });
  const recapData = recapQuery.data;
  // The selected year as one report, for the PDF / PNG / share actions.
  const yearResultQuery = useYearResult(selectedYear, isAuthenticated);

  const yearOptions = useMemo(() => {
    const set = new Set<number>([currentYear, selectedYear]);
    for (const y of yearsData?.years ?? []) set.add(y.year);
    return Array.from(set).sort((a, b) => b - a);
  }, [yearsData, currentYear, selectedYear]);

  const historyParams = {
    userId: user?.id ?? "",
    year: selectedYear,
    ...(filters.q ? { q: filters.q } : {}),
    ...(filters.tags.length > 0 ? { tags: filters.tags.join(",") } : {}),
  };
  const feedParams = new URLSearchParams({ view: "cards", year: String(selectedYear), q: filters.q, tags: filters.tags.join(",") });
  const historyFeed = useCursorFeed<SavedImpact, "records">(
    ["/api/impact/history", "cards", historyParams], `/api/impact/history?${feedParams}`, "records", isAuthenticated,
  );
  const summaryQuery = useImpactHistorySummary(user?.id ?? "", isAuthenticated, {
    year: selectedYear, q: filters.q || undefined, tags: filters.tags.join(",") || undefined,
  });
  const isLoading = historyFeed.isLoading || summaryQuery.isLoading;
  const serverError = historyFeed.isError || summaryQuery.isError;

  const [localRecords, setLocalRecords] = useState<LocalRecord[]>(() =>
    isAuthenticated ? [] : getLocalHistory()
  );

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [focusedRecordId, setFocusedRecordId] = useState<string | null>(null);
  const detailId = expandedId ?? focusedRecordId;
  const detailQuery = useQuery<{ records: SavedImpact[] }>({
    queryKey: ["/api/impact/history", "detail", detailId],
    enabled: isAuthenticated && !!detailId,
    queryFn: () => apiJson(`/api/impact/history?recordId=${encodeURIComponent(detailId!)}`),
  });
  const pageRecords = historyFeed.data?.records ?? [];
  const focusedRecord = detailQuery.data?.records[0];
  const serverData = historyFeed.data ? {
    records: [
      ...pageRecords.map(r => focusedRecord?.id === r.id ? focusedRecord : r),
      ...(focusedRecord && !pageRecords.some(r => r.id === focusedRecord.id) ? [focusedRecord] : []),
    ],
    streak: summaryQuery.data?.streak,
  } : undefined;
  // Set when the user clicks a chart point: the matching record card scrolls
  // into view, expands, and flashes briefly so it's obvious which one it is.
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const recordRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
  }, []);

  const jumpToRecord = (recordId: string) => {
    setFocusedRecordId(recordId);
    setExpandedId(recordId);
    setHighlightedId(recordId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlightedId(null), 2000);
    // Wait a tick so the detail section has expanded before scrolling.
    requestAnimationFrame(() => {
      recordRefs.current.get(recordId)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  };
  useEffect(() => {
    if (focusedRecord) recordRefs.current.get(focusedRecord.id)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [focusedRecord]);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [originalEditValue, setOriginalEditValue] = useState("");
  const [editDate, setEditDate] = useState("");
  const [originalEditDate, setOriginalEditDate] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [withdrawingShareId, setWithdrawingShareId] = useState<string | null>(null);
  const [withdrawingShareBusy, setWithdrawingShareBusy] = useState(false);
  const [fixingDonationsId, setFixingDonationsId] = useState<string | null>(null);
  const todayIso = new Date().toISOString().slice(0, 10);
  const [showResetModal, setShowResetModal] = useState(false);
  const editInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  const updateRecord = useUpdateImpactRecord();
  const deleteRecord = useDeleteImpactRecord();
  const deleteAll = useDeleteAllImpactRecords();

  // Deferred report sharing: members (not managers) of an active
  // explicit-submission org can launch Review & share from History.
  const { data: shareOrgData } = useMyOrg();
  // Members choose which of their organisation's groups each activity counts for.
  const { data: myGroups } = useMyGroups(shareOrgData?.org?.membershipStatus === "active");
  const memberGroups = joinedGroups(myGroups);
  // No membershipStatus gate: organisations accept submissions from pending
  // members too, and the server re-checks eligibility on the share endpoint
  // regardless. Which records qualify comes from the server, so this never
  // drifts from its rule: saved reports and Quick Log entries the
  // organisation has not been sent (in an automatic-sharing organisation,
  // only those dated before the member's sharing date).
  const shareOrgEligible = !!shareOrgData?.org && shareOrgData.org.role !== "manager";
  const { data: shareableData } = useShareableRecords(shareOrgEligible);
  const shareableRecordIds = new Set((shareableData?.records ?? []).map(r => String(r.id)));

  type MatchInfoEntry = { recordId: string; matchedValue: number; hoursMatched: number; donationsMatched: number; cappedAtMonthlyLimit: boolean };
  type MatchInfoResponse = { org: { id: string; name: string } | null; matches: MatchInfoEntry[] };
  const { data: matchInfo } = useQuery<MatchInfoResponse>({
    queryKey: ["impact-match-info", user?.id ?? ""],
    enabled: isAuthenticated,
    queryFn: async () => {
      return apiJson(`/api/impact/match-info`, { errorMessage: "Failed to load match info" });
    },
  });
  const matchByRecordId = new Map<string, MatchInfoEntry>();
  (matchInfo?.matches ?? []).forEach(m => matchByRecordId.set(m.recordId, m));
  const orgName = matchInfo?.org?.name ?? null;
  // Match-info is all-time; the dashboard now shows a single calendar year
  // at a time, so only sum matches that belong to records in `serverData`
  // (which is already year-filtered by the API). This keeps the year total
  // honest when the user flips between years.
  const yearRecordIds = new Set((summaryQuery.data?.records ?? []).map(r => String(r.id)));
  const lifetimeMatched = (matchInfo?.matches ?? [])
    .filter(m => yearRecordIds.has(String(m.recordId)))
    .reduce((s, m) => s + m.matchedValue, 0);

  const numericRecordIds: number[] = isAuthenticated
    ? (serverData?.records ?? [])
        .map(r => parseInt(String(r.id), 10))
        .filter(n => Number.isFinite(n))
    : [];
  const recordIdsKey = numericRecordIds.join(",");
  const { data: attachmentCounts } = useQuery<{ records: Record<string, number> }>({
    queryKey: ["attachment-counts-records", recordIdsKey],
    enabled: isAuthenticated && numericRecordIds.length > 0,
    queryFn: async () => {
      const res = await fetch(
        `${BASE}/api/attachments/counts?recordIds=${encodeURIComponent(recordIdsKey)}`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Failed to load attachment counts");
      return res.json();
    },
  });
  const photoCountByRecordId = attachmentCounts?.records ?? {};

  useEffect(() => {
    if (editingId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingId]);

  const invalidateHistory = () => {
    queryClient.invalidateQueries({ queryKey: [`/api/impact/history`] });
    // The year-picker dropdown is fed by a separate query; invalidate it too
    // so editing an entry's date (which can move it into a new calendar year)
    // immediately surfaces that year as an option.
    queryClient.invalidateQueries({ queryKey: ["impact-years", user?.id ?? ""] });
    // The year-total card is fed by the reconciled recap endpoint; refresh
    // ALL cached recap years, not just the selected one — editing an entry's
    // date can move value between two calendar years' totals.
    queryClient.invalidateQueries({
      predicate: q => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/impact/recap/"),
    });
    // Which saved records can still be sent to the organisation.
    queryClient.invalidateQueries({ queryKey: SHAREABLE_RECORDS_KEY });
  };

  // One-tap repair for entries saved before the donation-inflation fix
  // (e.g. "£72 a year" valued as a weekly habit). Server records go through
  // the API so dashboard totals update everywhere; signed-out records are
  // repaired directly in localStorage.
  const handleFixDonations = async (record: AnyRecord) => {
    setFixingDonationsId(String(record.id));
    try {
      if (isAuthenticated) {
        const res = await fetch(`${BASE}/api/impact/${record.id}/fix-donations`, {
          method: "POST",
          credentials: "include",
        });
        if (!res.ok) throw new Error("Server error");
        invalidateHistory();
      } else {
        const lr = record as LocalRecord;
        const repaired = repairLocalInflatedDonations(lr.impactResult as Parameters<typeof repairLocalInflatedDonations>[0]);
        if (repaired) {
          const updated = localRecords.map(r =>
            r.id === lr.id ? { ...r, impactResult: repaired as unknown as ImpactResult } : r
          );
          saveLocalHistory(updated);
          setLocalRecords(updated);
        }
      }
      toast({
        title: "Entry corrected",
        description: "Your donation is now counted pound for pound at its true value.",
      });
    } catch {
      toast({
        title: "Couldn't fix this entry",
        description: "Something went wrong. Please try again.",
        variant: "destructive",
      });
    } finally {
      setFixingDonationsId(null);
    }
  };

  const handleDownloadPdf = async (recordId: string, recordName: string) => {
    setDownloadingPdfId(recordId);
    try {
      const res = await fetch(`${BASE}/api/impact/pdf?recordId=${encodeURIComponent(recordId)}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Server error");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `my-impact-${recordName.replace(/\s+/g, "-").toLowerCase()}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      toast({ title: "PDF export failed", description: "Could not generate the PDF. Please try again.", variant: "destructive" });
    } finally {
      setDownloadingPdfId(null);
    }
  };

  const handleStartEdit = (record: { id: string; period?: string | null; name: string; entryDate?: string | null }) => {
    setEditingId(record.id);
    const initialLabel = record.period ?? record.name ?? "";
    setEditValue(initialLabel);
    setOriginalEditValue(initialLabel);
    const initialDate = record.entryDate ?? "";
    setEditDate(initialDate);
    setOriginalEditDate(initialDate);
    setDeletingId(null);
  };

  const handleSaveEdit = async (recordId: string) => {
    const trimmed = editValue.trim();
    const labelChanged = !!trimmed && trimmed !== originalEditValue.trim();
    const dateChanged = !!editDate && editDate !== originalEditDate;
    if (!labelChanged && !dateChanged) {
      setEditingId(null);
      return;
    }
    if (isAuthenticated) {
      try {
        const data: { periodLabel?: string; entryDate?: string } = {};
        if (labelChanged) data.periodLabel = trimmed;
        if (dateChanged) data.entryDate = editDate;
        await updateRecord.mutateAsync({ id: recordId, data });
        invalidateHistory();
        toast({
          title: dateChanged && labelChanged
            ? "Entry updated"
            : dateChanged
              ? "Entry date updated"
              : "Period label updated",
        });
      } catch {
        toast({ title: "Update failed", description: "Could not update the entry. Please try again.", variant: "destructive" });
      }
    } else {
      const updated = localRecords.map(r =>
        r.id === recordId
          ? {
              ...r,
              ...(labelChanged ? { period: trimmed } : {}),
              // Local guest mode tracks creation time only; rewriting createdAt
              // keeps the local history list reflecting the user's chosen date.
              ...(dateChanged ? { createdAt: new Date(editDate).toISOString() } : {}),
            }
          : r
      );
      saveLocalHistory(updated);
      setLocalRecords(updated);
      toast({ title: dateChanged ? "Entry date updated" : "Period label updated" });
    }
    setEditingId(null);
  };

  const handleCancelEdit = () => {
    setEditingId(null);
  };

  // Open an existing entry for in-place editing in the wizard. We load its
  // saved activities (plus date/location and derived contribution inputs)
  // into the wizard and remember its id so the eventual save targets the
  // same row — the server recomputes the social value and updates the entry
  // instead of inserting a duplicate. The record's period label is carried
  // along so the edit doesn't silently relabel it.
  const handleEditActivities = (r: AnyRecord) => {
    if (!r.impactResult) return;
    const lockedBy = (r as { hoursLockedBy?: string | null }).hoursLockedBy;
    if (lockedBy) {
      toast({ title: "These hours are approved", description: approvedHoursText(lockedBy) });
      return;
    }
    const activities = ((r as { activities?: SelectedActivity[] }).activities ?? []) as SelectedActivity[];
    // Recover the contribution inputs the entry was saved with. The raw inputs
    // aren't stored, but both are derivable from the saved result:
    //  - donationsGBP === donationsValue (the engine stores donations 1:1)
    //  - additionalVolunteerHours === totalHours minus the summed activity
    //    hours, where "activity hours" covers BOTH predefined activities and
    //    custom ("describe your own") ones — the engine adds custom hours to
    //    totalHours too, and the edit flow restores custom activities
    //    separately, so leaving them in here would double-count them as
    //    extra hours. Custom hours live in the stored result's breakdowns
    //    under category "Custom".
    // Clamp to avoid a tiny negative from rounding when there are no extras.
    const predefinedHours = activities.reduce((sum, a) => sum + (a.hoursPerYear ?? 0), 0);
    const breakdowns = (r.impactResult.activityBreakdowns ?? []) as Array<{ category?: string; hours?: number }>;
    const customHours = breakdowns
      .filter(b => b.category === "Custom")
      .reduce((sum, b) => sum + (b.hours ?? 0), 0);
    const donationsGBP = Math.max(0, r.impactResult.donationsValue ?? 0);
    const additionalVolunteerHours = Math.max(0, (r.impactResult.totalHours ?? 0) - predefinedHours - customHours);
    const histRecord: HistoryRecord = {
      impactResult: r.impactResult,
      activities,
      region: (r as { region?: string | null }).region ?? null,
      outwardCode: (r as { outwardCode?: string | null }).outwardCode ?? null,
      lat: (r as { lat?: number | null }).lat ?? null,
      lng: (r as { lng?: number | null }).lng ?? null,
      entryDate: (r as { entryDate?: string | null }).entryDate ?? null,
      location: (r as { location?: HistoryRecord["location"] }).location ?? null,
      donationsGBP,
      additionalVolunteerHours,
      // Carry the stored authoritative report period into the wizard so the
      // Results hero queries the calendar year the server keeps this record
      // in (the server preserves the stored period on edits).
      reportStartDate: (r as { reportStartDate?: string | null }).reportStartDate ?? null,
      reportEndDate: (r as { reportEndDate?: string | null }).reportEndDate ?? null,
      reportPeriodType: (r as { reportPeriodType?: string | null }).reportPeriodType ?? null,
    };
    loadRecordForEdit(histRecord, String(r.id), r.period ?? null);
    navigate("/wizard/activities");
  };

  // Deep link from the Results habit-conflict dialog: /history?edit=<id>
  // jumps straight into the wizard edit flow for that record once the
  // history data has loaded. The param is consumed exactly once.
  const [pendingEditId, setPendingEditId] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get("edit");
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (!pendingEditId || !isAuthenticated) return;
    if (detailId !== pendingEditId) { setFocusedRecordId(pendingEditId); return; }
    if (detailQuery.isLoading) return;
    const target = detailQuery.data?.records.find(r => String(r.id) === pendingEditId);
    setPendingEditId(null);
    if (target) {
      handleEditActivities(target as AnyRecord);
    } else {
      toast({ title: "Entry not found", description: "The entry you tried to edit may be in a different year.", variant: "destructive" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingEditId, isAuthenticated, detailId, detailQuery.data, detailQuery.isLoading]);

  const handleConfirmDelete = async (recordId: string) => {
    if (isAuthenticated) {
      try {
        await deleteRecord.mutateAsync({ id: recordId });
        invalidateHistory();
        toast({ title: "Record deleted" });
      } catch {
        toast({ title: "Delete failed", description: "Could not delete the record. Please try again.", variant: "destructive" });
      }
    } else {
      const updated = localRecords.filter(r => r.id !== recordId);
      saveLocalHistory(updated);
      setLocalRecords(updated);
      toast({ title: "Record deleted" });
    }
    setDeletingId(null);
    if (expandedId === recordId) setExpandedId(null);
  };

  const handleWithdrawShare = async (twinId: number, personalRecordId: string) => {
    setWithdrawingShareBusy(true);
    try {
      const res = await fetch(`${BASE}/api/org/member-submissions/${twinId}`, {
        method: "DELETE",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast({ title: "Withdraw failed", description: data.error ?? "Could not withdraw the submission.", variant: "destructive" });
      } else {
        toast({ title: "Submission withdrawn", description: "Your report has been removed from your organisation's view." });
        invalidateHistory();
        if (expandedId === personalRecordId) setExpandedId(null);
      }
    } catch {
      toast({ title: "Withdraw failed", description: "Could not reach the server. Please try again.", variant: "destructive" });
    } finally {
      setWithdrawingShareBusy(false);
      setWithdrawingShareId(null);
    }
  };

  const handleResetAll = async () => {
    if (isAuthenticated) {
      try {
        await deleteAll.mutateAsync();
        invalidateHistory();
        toast({ title: "All records deleted" });
      } catch {
        toast({ title: "Reset failed", description: "Could not delete all records. Please try again.", variant: "destructive" });
      }
    } else {
      saveLocalHistory([]);
      setLocalRecords([]);
      toast({ title: "All records deleted" });
    }
    setShowResetModal(false);
    setExpandedId(null);
  };

  const availableTags = useMemo(() => {
    const set = new Set<string>();
    const serverRecs = isAuthenticated ? (summaryQuery.data?.records ?? []) : [];
    for (const r of serverRecs) for (const t of (r as { tags?: string[] }).tags ?? []) set.add(t);
    for (const r of localRecords) for (const t of r.tags ?? []) set.add(t);
    for (const t of filters.tags) set.add(t);
    return Array.from(set).sort();
  }, [isAuthenticated, summaryQuery.data, localRecords, filters.tags]);

  if (isLoading && isAuthenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div
          className="animate-spin w-10 h-10 border-4 border-primary border-t-transparent rounded-full"
          role="status"
          aria-label="Loading"
        />
      </div>
    );
  }

  if (serverError && isAuthenticated) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-20 flex flex-col items-center gap-4 text-center">
        <AlertTriangle className="w-10 h-10 text-destructive" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">Could not load your history. Please try refreshing the page.</p>
        <button
          onClick={() => queryClient.invalidateQueries({ queryKey: [`/api/impact/history`] })}
          className="text-sm text-primary underline hover:text-primary/80"
        >
          Try again
        </button>
      </div>
    );
  }

  const allServerRecords: AnyRecord[] = isAuthenticated
    ? (serverData?.records || [])
    : localRecords;

  // For local-only mode, filter client-side using the same URL state.
  function localMatches(record: LocalRecord): boolean {
    if (filters.q) {
      const q = filters.q.toLowerCase();
      const haystack = [
        record.name,
        record.period ?? "",
        ...(record.activities?.map(a => (a as { description?: string }).description ?? "") ?? []),
      ].join(" ").toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    if (filters.tags.length > 0) {
      const recordTags = record.tags ?? [];
      if (!filters.tags.every(t => recordTags.includes(t))) return false;
    }
    return true;
  }

  const records: AnyRecord[] = isAuthenticated
    ? allServerRecords
    : localRecords.filter(localMatches);

  const hasFilter = !!filters.q || filters.tags.length > 0;
  const isFilteredEmpty = hasFilter && records.length === 0;

  // For computing the chart and stats, use the unfiltered set when available
  // so the "all-time" totals stay meaningful.
  const allRecords: AnyRecord[] = isAuthenticated
    ? summaryQuery.data?.records ?? []
    : localRecords;

  async function handleTagsChange(recordId: string, nextTags: string[]) {
    if (isAuthenticated) {
      try {
        await updateRecord.mutateAsync({ id: recordId, data: { tags: nextTags } });
        invalidateHistory();
      } catch {
        toast({ title: "Could not update tags", description: "Please try again.", variant: "destructive" });
      }
    } else {
      const updated = localRecords.map(r => r.id === recordId ? { ...r, tags: nextTags } : r);
      saveLocalHistory(updated);
      setLocalRecords(updated);
    }
  }

  // Sort records chronologically by period where available (yearly labels sort
  // to the start of the year, monthly labels to the start of the month),
  // falling back to created date, so the running total never goes backwards.
  function periodSortKey(r: AnyRecord): number {
    const label = r.period?.trim();
    if (label) {
      if (/^\d{4}$/.test(label)) return Date.UTC(parseInt(label, 10), 0, 1);
      const m = label.match(/(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})/i);
      if (m) {
        const monthIndex = ["january","february","march","april","may","june","july","august","september","october","november","december"]
          .indexOf(m[1].toLowerCase());
        return Date.UTC(parseInt(m[2], 10), monthIndex, 1);
      }
    }
    return new Date(r.createdAt).getTime();
  }

  const chartData = (() => {
    const sorted = [...allRecords]
      .filter(r => r.impactResult?.totalValue != null)
      .sort((a, b) => {
        const diff = periodSortKey(a) - periodSortKey(b);
        if (diff !== 0) return diff;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });
    let runningTotal = 0;
    return sorted.map(r => {
      const delta = r.impactResult.totalValue;
      runningTotal += delta;
      const breakdowns = (r.impactResult.activityBreakdowns ?? []) as Breakdown[];
      const rankedActivities = [...breakdowns]
        .filter(b => b && b.activityName)
        .sort((a, b) => (b.impactValue ?? 0) - (a.impactValue ?? 0));
      return {
        recordId: String(r.id),
        date: r.period || new Date(r.createdAt).toLocaleDateString("en-GB", { month: "short", year: "2-digit" }),
        fullDate: r.period || new Date(r.createdAt).toLocaleDateString("en-GB"),
        delta,
        total: runningTotal,
        topActivities: rankedActivities.slice(0, 3).map(b => ({
          name: b.activityName,
          value: b.impactValue ?? 0,
        })),
        moreCount: Math.max(0, rankedActivities.length - 3),
      };
    });
  })();

  const latest = allRecords[0];
  // Raw client-side sum — used only as the signed-out fallback (local records
  // never contain estimates or org shares, so a plain sum is correct there).
  const allTimeTotal = allRecords.reduce((sum, r) => sum + (r.impactResult?.totalValue ?? 0), 0);
  // Signed-in users get the reconciled annual total from the recap endpoint —
  // the same figure the Results page hero shows — so estimate-vs-actual
  // overlaps and report-share copies are de-duplicated identically on both
  // pages. Matched funding is still added on top.
  const yearTotalBase = isAuthenticated && recapData ? recapData.totalValue : allTimeTotal;

  return (
    <div className="max-w-4xl mx-auto px-4 py-10">
      <div className="mb-8 flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <h1 className="text-2xl font-display font-semibold text-foreground">My impact history</h1>
            {isAuthenticated && serverData?.streak && gamificationEnabled && (
              <StreakChip streak={serverData.streak} showLongest />
            )}
          </div>
          <p className="text-sm text-muted-foreground">Calendar-year totals for everything you've logged.</p>
          <div className="mt-3 inline-flex items-center gap-2">
            <label htmlFor="year-picker" className="text-xs text-muted-foreground">Showing</label>
            <select
              id="year-picker"
              value={selectedYear}
              onChange={e => setSelectedYear(parseInt(e.target.value, 10))}
              className="px-2 py-1.5 rounded-md border border-border bg-white text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              data-testid="select-history-year"
            >
              {yearOptions.map(y => (
                <option key={y} value={y}>{y}{y === currentYear ? " (this year)" : ""}</option>
              ))}
            </select>
          </div>
        </div>
        {records.length > 0 && (
          <button
            onClick={() => setShowResetModal(true)}
            className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-destructive/40 text-destructive text-xs font-medium hover:bg-destructive/5 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            Reset all
          </button>
        )}
      </div>

      <QuickLog showManageLink />

      <div className="mb-6">
        <SearchTagFilter
          searchValue={filters.q}
          onSearchChange={setSearch}
          searchPlaceholder="Search records, periods, or activities…"
          availableTags={availableTags}
          selectedTags={filters.tags}
          onToggleTag={toggleTag}
          onClearAll={clearAll}
        />
      </div>

      {(() => {
        const recent = (records as Array<AnyRecord & { verification?: { status: string; orgName: string; reason: string | null; decidedAt: string | null } }>)
          .map(r => r.verification)
          .filter((v): v is { status: string; orgName: string; reason: string | null; decidedAt: string | null } =>
            !!v && !!v.decidedAt && (Date.now() - new Date(v.decidedAt).getTime()) < 7 * 24 * 60 * 60 * 1000
          );
        const approved = recent.filter(v => v.status === "approved").length;
        const rejected = recent.filter(v => v.status === "rejected");
        if (approved === 0 && rejected.length === 0) return null;
        return (
          <div className="mb-6 rounded-xl border border-green-200 bg-green-50/60 p-4 flex items-start gap-3">
            <BadgeCheck className="w-5 h-5 text-green-600 mt-0.5 shrink-0" aria-hidden="true" />
            <div className="text-xs text-foreground">
              {approved > 0 && (
                <p className="font-medium">
                  {approved} of your records {approved === 1 ? "was" : "were"} verified by your organisation in the last 7 days.
                </p>
              )}
              {rejected.length > 0 && (
                <p className={approved > 0 ? "mt-1 text-muted-foreground" : "font-medium"}>
                  {rejected.length} record{rejected.length === 1 ? "" : "s"} {rejected.length === 1 ? "was" : "were"} declined
                  {rejected[0]?.reason ? `, reason: "${rejected[0].reason}"` : ""}.
                </p>
              )}
            </div>
          </div>
        );
      })()}

      {isFilteredEmpty ? (
        <div className="bg-white border border-dashed border-border rounded-xl py-16 text-center">
          <FileText className="w-8 h-8 text-muted-foreground/40 mx-auto mb-3" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground mb-1">No matches found</p>
          <p className="text-xs text-muted-foreground mb-5">Try adjusting your search or filters.</p>
          <button
            onClick={clearAll}
            className="text-xs font-semibold text-primary hover:underline"
          >
            Reset all filters
          </button>
        </div>
      ) : allRecords.length === 0 && !hasFilter ? (
        <div className="bg-white border border-dashed border-border rounded-xl py-16 text-center">
          <TrendingUp className="w-8 h-8 text-muted-foreground/40 mx-auto mb-3" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground mb-1">No records yet</p>
          <p className="text-xs text-muted-foreground mb-5">Complete the calculator and save a record to start tracking your impact.</p>
          <Link
            href="/wizard/actions"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-primary text-white text-xs font-medium hover:bg-primary/90 transition-colors"
          >
            Calculate my impact <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <>
          {/* Summary stat */}
          {latest && (
            <motion.div
              className="grid grid-cols-2 gap-3 mb-6"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
            >
              <div className="bg-white border border-border rounded-xl p-5">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest mb-1">{selectedYear} total</p>
                {/* Base figure is the reconciled server total shared with the
                    Results hero. Org matched funding is deliberately added on
                    top HERE ONLY (per product spec: "matched-funding amount is
                    still added on top as today") and is called out separately
                    below so the shared base remains recognisable. */}
                <p className="text-2xl font-display font-bold text-foreground" data-testid="text-history-year-total">{formatCurrency(yearTotalBase + lifetimeMatched)}</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Across {allRecords.length} {allRecords.length === 1 ? "record" : "records"} in {selectedYear}
                </p>
                {lifetimeMatched > 0 && orgName && (
                  <p className="text-[11px] text-primary font-semibold mt-1.5 flex items-center gap-1">
                    <Sparkles className="w-3 h-3" aria-hidden="true" />
                    {formatCurrency(lifetimeMatched)} matched by {orgName}
                  </p>
                )}
              </div>
              <div className="bg-white border border-border rounded-xl p-5">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest mb-1">Latest entry</p>
                <p className="text-2xl font-display font-bold text-foreground">{formatCurrency(latest.impactResult?.totalValue ?? 0)}</p>
                <p className="text-xs text-muted-foreground mt-1">{latest.period || new Date(latest.createdAt).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</p>
              </div>
            </motion.div>
          )}

          {/* Report actions for the whole year, so returning users don't have
              to open an entry's full report to download or share. */}
          {yearResultQuery.data && yearResultQuery.data.recordCount > 0 && (
            <div className="mb-6">
              <ReportActions
                result={yearResultQuery.data.result}
                {...yearReportCopy(selectedYear, formatCurrency(yearResultQuery.data.result.totalValue))}
                source="history"
              />
              {lifetimeMatched > 0 && orgName && (
                <p className="text-xs text-muted-foreground mt-2">
                  The report covers your own entries, without matched funding.
                </p>
              )}
            </div>
          )}

          {/* Year-over-year comparison */}
          {yoyData && (() => {
            const { selectedTotal, priorPeriodTotal, priorYearTotal, isCurrentYear, priorYear, hasPriorData, priorPeriodCount } = yoyData;
            const cutoff = new Date(yoyData.cutoffDate);
            const cutoffLabel = cutoff.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
            const baseline = priorPeriodTotal;
            const diff = selectedTotal - baseline;
            const pct = baseline > 0 ? (diff / baseline) * 100 : null;
            const ahead = diff >= 0;
            const noPriorPeriod = priorPeriodCount === 0;

            // Headline copy varies by data state.
            let headline: ReactNode;
            if (!hasPriorData) {
              headline = (
                <>No data yet for {priorYear}, keep logging and you'll have a comparison next year.</>
              );
            } else if (noPriorPeriod) {
              headline = (
                <>
                  You've logged <strong>{formatCurrency(selectedTotal)}</strong> in {selectedYear}.
                  No {priorYear} entries by {cutoffLabel}, but {priorYear} totalled <strong>{formatCurrency(priorYearTotal)}</strong> for the year.
                </>
              );
            } else if (pct !== null) {
              headline = (
                <>
                  <strong>{formatCurrency(selectedTotal)}</strong>{isCurrentYear ? " so far" : ""} in {selectedYear}:{" "}
                  <span className={ahead ? "text-green-700" : "text-amber-700"}>
                    {Math.abs(pct).toFixed(0)}% {ahead ? "ahead of" : "behind"}
                  </span>{" "}
                  {isCurrentYear ? `this point in ${priorYear}` : `${priorYear}`} ({formatCurrency(baseline)}).
                </>
              );
            } else {
              headline = (
                <>
                  <strong>{formatCurrency(selectedTotal)}</strong>{isCurrentYear ? " so far" : ""} in {selectedYear}.
                </>
              );
            }

            return (
              <motion.div
                className={`mb-6 rounded-xl border p-5 ${ahead ? "border-green-200 bg-green-50/50" : "border-amber-200 bg-amber-50/40"}`}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.05 }}
                data-testid="card-yoy-comparison"
              >
                <div className="flex items-start gap-3">
                  <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${ahead ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>
                    <TrendingUp className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-1">
                      Year-over-year
                    </p>
                    <p className="text-sm text-foreground leading-relaxed">{headline}</p>
                    {hasPriorData && (
                      <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                        <div>
                          <p className="text-[10px] text-muted-foreground uppercase tracking-wider">{selectedYear}{isCurrentYear ? " (to " + cutoffLabel + ")" : ""}</p>
                          <p className="text-sm font-semibold text-foreground">{formatCurrency(selectedTotal)}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-muted-foreground uppercase tracking-wider">
                            {priorYear}{isCurrentYear ? " (same period)" : ""}
                          </p>
                          <p className="text-sm font-semibold text-foreground">{formatCurrency(baseline)}</p>
                          {isCurrentYear && priorYearTotal > baseline && (
                            <p className="text-[10px] text-muted-foreground mt-0.5">
                              Full year: {formatCurrency(priorYearTotal)}
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })()}

          {/* Chart */}
          <motion.div
            className="bg-white border border-border rounded-xl p-5 mb-6"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
          >
            <figure className="m-0">
            <figcaption className="text-sm font-semibold text-foreground mb-4">Social value over time</figcaption>
            <div className="h-[240px] w-full" role="img" aria-label="Chart showing your cumulative social value over time">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={chartData}
                  margin={{ top: 10, right: 10, left: 0, bottom: 0 }}
                  onClick={(state: { activePayload?: Array<{ payload?: { recordId?: string } }> }) => {
                    const id = state?.activePayload?.[0]?.payload?.recordId;
                    if (id) jumpToRecord(id);
                  }}
                  style={{ cursor: "pointer" }}
                >
                  <defs>
                    <linearGradient id="runningTotalFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--brand-orange-bright)" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="var(--brand-orange-bright)" stopOpacity={0.05} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="date"
                    axisLine={false} tickLine={false}
                    tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                    dy={8}
                  />
                  <YAxis
                    axisLine={false} tickLine={false}
                    tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                    tickFormatter={v => `£${(v / 1000).toFixed(1)}k`}
                  />
                  <RechartsTooltip
                    content={({ active, payload }) => {
                      const p = payload?.[0]?.payload;
                      if (!active || !p) return null;
                      return (
                        <div className="rounded-lg border border-border bg-white px-3 py-2.5 shadow-sm text-xs" data-testid="tooltip-history-chart">
                          <p className="font-semibold text-foreground">+{formatCurrency(p.delta)} — {p.fullDate}</p>
                          <p className="text-muted-foreground mt-0.5">Running total: {formatCurrency(p.total)}</p>
                          {p.topActivities?.length > 0 && (
                            <div className="mt-2 pt-2 border-t border-border space-y-1">
                              {p.topActivities.map((a: { name: string; value: number }, i: number) => (
                                <div key={i} className="flex items-center justify-between gap-4">
                                  <span className="text-foreground/80 truncate max-w-[160px]">{a.name}</span>
                                  <span className="font-medium text-foreground shrink-0">{formatCurrency(a.value)}</span>
                                </div>
                              ))}
                              {p.moreCount > 0 && (
                                <p className="text-muted-foreground">and {p.moreCount} more</p>
                              )}
                            </div>
                          )}
                          <p className="mt-2 pt-2 border-t border-border text-[10px] text-muted-foreground">
                            Click to see full details
                          </p>
                        </div>
                      );
                    }}
                  />
                  <Area
                    type="stepAfter"
                    dataKey="total"
                    stroke="var(--brand-orange-bright)"
                    strokeWidth={2}
                    fill="url(#runningTotalFill)"
                    dot={{ r: 3, fill: "var(--brand-orange-bright)", strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            </figure>
          </motion.div>

          {/* Search & tag filters */}
          <SearchTagFilter
            searchValue={filters.q}
            onSearchChange={setSearch}
            searchPlaceholder="Search by activity, period, or notes…"
            availableTags={availableTags}
            selectedTags={filters.tags}
            onToggleTag={toggleTag}
            onClearAll={clearAll}
          />

          {/* Record list */}
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-foreground mb-3">
              {hasFilter ? `Matching records (${allRecords.length})` : "All records"}
            </h3>
            {isFilteredEmpty && (
              <div className="bg-white border border-dashed border-border rounded-xl py-10 text-center">
                <p className="text-sm font-medium text-foreground mb-1">No matches</p>
                <p className="text-xs text-muted-foreground mb-4">
                  No records match your search or selected tags.
                </p>
                <button
                  onClick={clearAll}
                  className="text-xs text-primary underline underline-offset-2 hover:text-primary/80"
                >
                  Reset filters
                </button>
              </div>
            )}
            {isAuthenticated && <LoadMoreRecords feed={historyFeed} />}
            {detailQuery.isError && <p role="alert" className="text-sm text-destructive">Could not load this entry. Close and reopen it to retry.</p>}
            {detailQuery.isFetching && <p role="status" className="text-sm text-muted-foreground">Loading entry details…</p>}
            {records.map((record, i) => {
              const isOpen = expandedId === record.id;
              const isEditing = editingId === record.id;
              const hoursLockedBy = (record as { hoursLockedBy?: string | null }).hoursLockedBy ?? null;
              const isDeleting = deletingId === record.id;
              const isWithdrawingShare = withdrawingShareId === record.id;
              const activityCount = record.impactResult?.activityBreakdowns?.length ?? 0;
              const photoCount = photoCountByRecordId[String(record.id)] ?? 0;
              const match = matchByRecordId.get(record.id);
              const loggedValue = record.impactResult?.totalValue ?? 0;
              const matchedValue = match?.matchedValue ?? 0;
              const totalWithMatch = loggedValue + matchedValue;
              return (
                <motion.div
                  key={record.id}
                  ref={(el: HTMLDivElement | null) => {
                    if (el) recordRefs.current.set(String(record.id), el);
                    else recordRefs.current.delete(String(record.id));
                  }}
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: i * 0.07 }}
                  className={`bg-white border border-border rounded-lg overflow-hidden transition-shadow hover:shadow-sm ${
                    highlightedId === record.id ? "ring-2 ring-primary/60 shadow-md" : ""
                  }`}
                  style={{ borderColor: isOpen ? "hsl(var(--primary) / 0.4)" : undefined }}
                  data-testid={`card-record-${record.id}`}
                >
                  {/* Header row */}
                  <div className="w-full flex items-center justify-between p-4 text-left">
                    <button
                      onClick={() => !isEditing && setExpandedId(isOpen ? null : record.id)}
                      className="flex items-center gap-3 flex-1 min-w-0 hover:bg-muted/10 -m-1 p-1 rounded-md transition-colors"
                    >
                      <div
                        className="w-8 h-8 rounded-md flex items-center justify-center shrink-0 transition-colors"
                        style={{ backgroundColor: isOpen ? "var(--brand-orange-bright)" : "hsl(var(--muted))" }}
                      >
                        <Calendar className="w-3.5 h-3.5" style={{ color: isOpen ? "white" : "hsl(var(--muted-foreground))" }} aria-hidden="true" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          {isEditing ? (
                            <div className="flex items-center gap-1.5 flex-wrap" onClick={e => e.stopPropagation()}>
                              <input
                                ref={editInputRef}
                                type="text"
                                value={editValue}
                                onChange={e => setEditValue(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === "Enter") handleSaveEdit(record.id);
                                  if (e.key === "Escape") handleCancelEdit();
                                }}
                                className="text-xs border border-primary/40 rounded px-2 py-0.5 bg-white focus:outline-none focus:ring-1 focus:ring-primary/40 w-36"
                                aria-label="Edit period label"
                              />
                              {!hoursLockedBy && <input
                                type="date"
                                max={todayIso}
                                value={editDate}
                                onChange={e => setEditDate(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === "Enter") handleSaveEdit(record.id);
                                  if (e.key === "Escape") handleCancelEdit();
                                }}
                                className="text-xs border border-primary/40 rounded px-2 py-0.5 bg-white focus:outline-none focus:ring-1 focus:ring-primary/40"
                                aria-label="Edit entry date"
                                data-testid={`input-edit-entry-date-${record.id}`}
                              />}
                              <button
                                onClick={() => handleSaveEdit(record.id)}
                                className="p-1 rounded text-green-600 hover:bg-green-50 transition-colors"
                                aria-label="Save"
                                data-testid={`button-save-edit-${record.id}`}
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={handleCancelEdit}
                                className="p-1 rounded text-muted-foreground hover:bg-muted/20 transition-colors"
                                aria-label="Cancel"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <>
                              {record.period && (
                                <span
                                  className="inline-block text-[10px] font-semibold px-2 py-0.5 rounded-full"
                                  style={{ backgroundColor: "#213547", color: "white" }}
                                >
                                  {record.period}
                                </span>
                              )}
                              {!record.period && (
                                <p className="text-sm font-semibold text-foreground">{record.name}</p>
                              )}
                              {(() => {
                                // Plain-language distinction between an actually-logged
                                // occurrence and an annualised estimate. Older records
                                // (legacy/habit) don't get a badge to avoid mislabelling.
                                const kind = (record as { kind?: string | null }).kind;
                                if (kind === "quick_log") {
                                  return (
                                    <span
                                      className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200"
                                      title="A single activity you logged on the day it happened"
                                      data-testid={`badge-logged-${record.id}`}
                                    >
                                      Logged activity
                                    </span>
                                  );
                                }
                                if (kind === "annual_estimate") {
                                  return (
                                    <span
                                      className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200"
                                      title="An estimate of your activity over the year, from the Full Impact Report"
                                      data-testid={`badge-estimate-${record.id}`}
                                    >
                                      Yearly estimate
                                    </span>
                                  );
                                }
                                return null;
                              })()}
                              {(() => {
                                const v = (record as unknown as { verification?: { status: string; orgName: string; reason: string | null } }).verification;
                                if (!v) return null;
                                if (v.status === "approved") {
                                  return (
                                    <span
                                      title={`Verified by ${v.orgName}`}
                                      className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-green-50 text-green-700 border border-green-200"
                                    >
                                      <BadgeCheck className="w-3 h-3" aria-hidden="true" />
                                      Verified by {v.orgName}
                                    </span>
                                  );
                                }
                                if (v.status === "rejected") {
                                  return (
                                    <span
                                      title={v.reason ?? "Verification declined"}
                                      className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200"
                                    >
                                      <ShieldX className="w-3 h-3" aria-hidden="true" />
                                      Not verified{v.reason ? ` · ${v.reason}` : ""}
                                    </span>
                                  );
                                }
                                return null;
                              })()}
                              <RecordGroupControl
                                recordId={record.id}
                                groupId={(record as { orgGroupId?: string | null }).orgGroupId ?? null}
                                groups={memberGroups}
                              />
                              {(() => {
                                const sw = (record as { sharedWith?: { orgId: string; orgName: string; twinId: number } | null }).sharedWith;
                                if (!sw) return null;
                                const isConfirmingWithdraw = withdrawingShareId === record.id;
                                return (
                                  <span
                                    className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-violet-50 text-violet-700 border border-violet-200"
                                    data-testid={`badge-shared-with-${record.id}`}
                                  >
                                    <Building2 className="w-3 h-3" aria-hidden="true" />
                                    Shared with {sw.orgName}
                                    <button
                                      title="Withdraw this submission from your organisation"
                                      aria-label={`Withdraw submission from ${sw.orgName}`}
                                      data-testid={`button-withdraw-share-${record.id}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (isConfirmingWithdraw) {
                                          setWithdrawingShareId(null);
                                        } else {
                                          setWithdrawingShareId(record.id);
                                          setDeletingId(null);
                                          setExpandedId(null);
                                        }
                                      }}
                                      className="ml-0.5 rounded-full hover:bg-violet-200/60 transition-colors p-0.5 -mr-0.5"
                                    >
                                      <X className="w-2.5 h-2.5" aria-hidden="true" />
                                    </button>
                                  </span>
                                );
                              })()}
                              {(() => {
                                const vt = (record as { visibleTo?: { orgId: string; orgName: string } | null }).visibleTo;
                                if (!vt) return null;
                                return (
                                  <span
                                    title={`Automatically shared with ${vt.orgName} because you've consented to share your activity`}
                                    className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-teal-50 text-teal-700 border border-teal-200"
                                    data-testid={`badge-visible-to-${record.id}`}
                                  >
                                    <Building2 className="w-3 h-3" aria-hidden="true" />
                                    Automatically shared with {vt.orgName}
                                  </span>
                                );
                              })()}
                              {(() => {
                                // Deferred "Review & share": members can
                                // share a saved record from History too, not
                                // just from the post-save prompt, so one made
                                // before joining is never entered again. The
                                // server decides which records qualify
                                // (shareableRecordIds) and re-checks on submit.
                                //
                                // Hide the link while a live share exists — the member
                                // must withdraw it first. The link reappears automatically
                                // once the withdrawal invalidates the history query.
                                const swCheck = (record as { sharedWith?: { orgId: string; orgName: string; twinId: number } | null }).sharedWith;
                                if (swCheck) return null;
                                if (!shareOrgEligible) return null;
                                if (!shareableRecordIds.has(String(record.id))) return null;
                                return (
                                  <Link
                                    href={`/org/share-report/${record.id}`}
                                    onClick={(e) => e.stopPropagation()}
                                    className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 hover:bg-primary/15 transition-colors"
                                    title="Send selected activities to your organisation — your personal record stays unchanged"
                                    data-testid={`link-share-report-${record.id}`}
                                  >
                                    <Building2 className="w-3 h-3" aria-hidden="true" />
                                    Review &amp; share saved record
                                  </Link>
                                );
                              })()}
                            </>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {(() => {
                            // Prefer the activity date (when it happened) over the
                            // save timestamp for occurrence entries.
                            const ed = (record as { entryDate?: string | null }).entryDate;
                            const d = ed ? new Date(ed) : new Date(record.createdAt);
                            return d.toLocaleDateString("en-GB", {
                              weekday: "short", year: "numeric", month: "long", day: "numeric",
                            });
                          })()}
                          {(() => {
                            const loc = (record as { location?: { mode?: string; label?: string | null; townCity?: string | null; postcode?: string | null; region?: string | null } | null }).location;
                            if (!loc) return null;
                            const label = loc.mode === "online"
                              ? "Online"
                              : loc.mode === "multiple"
                                ? "Multiple locations"
                                : loc.label || loc.townCity || loc.postcode || loc.region;
                            if (!label) return null;
                            return (
                              <span className="ml-2 text-muted-foreground/80" data-testid={`record-location-${record.id}`}>
                                · <MapPin className="w-3 h-3 inline -mt-0.5" aria-hidden="true" /> {label}
                              </span>
                            );
                          })()}
                          {activityCount > 0 && (
                            <span className="ml-2 text-muted-foreground/60">· {activityCount} {activityCount === 1 ? "activity" : "activities"}</span>
                          )}
                          {photoCount > 0 && (
                            <span
                              className="ml-2 inline-flex items-center gap-0.5 text-muted-foreground/80"
                              aria-label={`${photoCount} ${photoCount === 1 ? "photo" : "photos"} attached`}
                            >
                              · <Camera className="w-3 h-3 inline" aria-hidden="true" /> {photoCount}
                            </span>
                          )}
                        </p>
                        {(() => {
                          // Authoritative report period coverage (Full Impact
                          // Report saves only). Legacy rows have NULL period
                          // fields and skip this line entirely.
                          const rs = (record as { reportStartDate?: string | null }).reportStartDate;
                          const re = (record as { reportEndDate?: string | null }).reportEndDate;
                          if (!rs || !re) return null;
                          const rt = (record as { reportPeriodType?: string | null }).reportPeriodType;
                          const typeLabel =
                            rt === "calendar" ? "Calendar year"
                            : rt === "academic" ? "Academic year"
                            : rt === "financial" ? "Financial year"
                            : rt === "custom" ? "Custom period"
                            : null;
                          const fmt = (isoDate: string) =>
                            new Date(isoDate + "T00:00:00Z").toLocaleDateString("en-GB", {
                              day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
                            });
                          return (
                            <p
                              className="text-[11px] text-muted-foreground/80 mt-0.5 inline-flex items-center gap-1"
                              data-testid={`record-report-period-${record.id}`}
                            >
                              <Calendar className="w-3 h-3 inline" aria-hidden="true" />
                              Covers {fmt(rs)} – {fmt(re)}
                              {typeLabel && <span className="text-muted-foreground/60">· {typeLabel}</span>}
                            </p>
                          );
                        })()}
                        {match && orgName && (
                          <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                              <Sparkles className="w-2.5 h-2.5" aria-hidden="true" />
                              Matched by {orgName}
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              Logged {formatCurrency(loggedValue)} · Matched {formatCurrency(matchedValue)} · Total {formatCurrency(totalWithMatch)}
                            </span>
                            {match.cappedAtMonthlyLimit && (
                              <span className="text-[10px] text-amber-600">· monthly cap reached</span>
                            )}
                          </div>
                        )}
                        {((record as { tags?: string[] }).tags ?? []).length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1.5">
                            {((record as { tags?: string[] }).tags ?? []).map(t => (
                              <span
                                key={t}
                                className="inline-block text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-muted/50 text-muted-foreground border border-border"
                              >
                                #{t}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </button>

                    <div className="flex items-center gap-2 shrink-0 ml-2">
                      {match ? (
                        <div className="text-right">
                          <p className="text-lg font-display font-bold text-foreground leading-tight">
                            {formatCurrency(totalWithMatch)}
                          </p>
                          <p className="text-[10px] text-muted-foreground leading-tight">
                            inc. <span className="text-primary font-semibold">{formatCurrency(matchedValue)}</span> matched
                          </p>
                        </div>
                      ) : (
                        <p className="text-lg font-display font-bold text-foreground">
                          {formatCurrency(loggedValue)}
                        </p>
                      )}

                      {/* Edit button */}
                      {!isEditing && !isDeleting && !isWithdrawingShare && (
                        <button
                          onClick={() => {
                            const recEntryDate = (record as { entryDate?: string | null }).entryDate
                              ?? new Date(record.createdAt).toISOString().slice(0, 10);
                            handleStartEdit({
                              id: record.id,
                              period: record.period ?? null,
                              name: record.name,
                              entryDate: recEntryDate,
                            });
                          }}
                          className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/20 transition-colors"
                          aria-label="Edit period label and date"
                          data-testid={`button-edit-record-${record.id}`}
                        >
                          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}

                      {/* Delete button / confirmation */}
                      {!isEditing && !isDeleting && !isWithdrawingShare && (
                        <button
                          onClick={() => { setDeletingId(record.id); setExpandedId(null); }}
                          className="p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/5 transition-colors"
                          aria-label="Delete record"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}

                      {!isEditing && (
                        <button
                          onClick={() => setExpandedId(isOpen ? null : record.id)}
                          className="p-1"
                          aria-label={isOpen ? "Collapse" : "Expand"}
                        >
                          {isOpen
                            ? <ChevronUp className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
                            : <ChevronDown className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
                          }
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Inline delete confirmation */}
                  <AnimatePresence initial={false}>
                    {isDeleting && (
                      <motion.div
                        key="delete-confirm"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.18, ease: "easeInOut" }}
                        style={{ overflow: "hidden" }}
                      >
                        <div className="flex items-center justify-between px-4 py-3 bg-destructive/5 border-t border-destructive/20">
                          <p className="text-xs text-destructive font-medium">Delete this record permanently?</p>
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => handleConfirmDelete(record.id)}
                              className="px-3 py-1.5 rounded-md bg-destructive text-white text-xs font-medium hover:bg-destructive/90 transition-colors"
                            >
                              Delete
                            </button>
                            <button
                              onClick={() => setDeletingId(null)}
                              className="px-3 py-1.5 rounded-md border border-border text-xs font-medium hover:bg-muted/20 transition-colors"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Inline withdraw-share confirmation */}
                  <AnimatePresence initial={false}>
                    {withdrawingShareId === record.id && (
                      <motion.div
                        key="withdraw-confirm"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.18, ease: "easeInOut" }}
                        style={{ overflow: "hidden" }}
                      >
                        {(() => {
                          const sw = (record as { sharedWith?: { orgId: string; orgName: string; twinId: number } | null }).sharedWith;
                          if (!sw) return null;
                          return (
                            <div className="flex items-center justify-between px-4 py-3 bg-violet-50 border-t border-violet-200">
                              <p className="text-xs text-violet-800 font-medium">
                                Remove this report from {sw.orgName}'s view?
                              </p>
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={() => handleWithdrawShare(sw.twinId, record.id)}
                                  disabled={withdrawingShareBusy}
                                  className="px-3 py-1.5 rounded-md bg-violet-700 text-white text-xs font-medium hover:bg-violet-800 transition-colors disabled:opacity-60"
                                  data-testid={`button-confirm-withdraw-${record.id}`}
                                >
                                  {withdrawingShareBusy ? "Withdrawing…" : "Withdraw"}
                                </button>
                                <button
                                  onClick={() => setWithdrawingShareId(null)}
                                  disabled={withdrawingShareBusy}
                                  className="px-3 py-1.5 rounded-md border border-violet-300 text-xs font-medium hover:bg-violet-100 transition-colors"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          );
                        })()}
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Expandable detail */}
                  <AnimatePresence initial={false}>
                    {isOpen && (!isAuthenticated || focusedRecord?.id === record.id) && (
                      <motion.div
                        key="detail"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: "easeInOut" }}
                        style={{ overflow: "hidden" }}
                      >
                        {(() => {
                          const overstatement = detectInflatedDonations(record.impactResult);
                          if (overstatement <= 0) return null;
                          const isFixing = fixingDonationsId === String(record.id);
                          return (
                            <div className="flex items-start gap-2.5 px-4 py-3 bg-amber-500/10 border-t border-amber-500/30">
                              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" aria-hidden="true" />
                              <div className="flex-1 min-w-0">
                                <p className="text-xs font-medium text-foreground">
                                  This entry overstates a donation by {formatCurrency(overstatement)}
                                </p>
                                <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                                  A money donation was valued using a time-based rate instead of pound for pound. Fix it to show the true amount you gave.
                                </p>
                              </div>
                              <button
                                onClick={() => handleFixDonations(record)}
                                disabled={isFixing}
                                className="shrink-0 px-3 py-1.5 rounded-md bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 transition-colors disabled:opacity-60"
                                data-testid={`button-fix-donations-${record.id}`}
                              >
                                {isFixing ? "Fixing…" : "Fix this entry"}
                              </button>
                            </div>
                          );
                        })()}
                        <RecordDetail
                          result={record.impactResult}
                          recordId={isAuthenticated ? (parseInt(String(record.id), 10) || undefined) : undefined}
                          hasDonations={(record.impactResult?.donationsValue ?? 0) > 0}
                        />
                        <div className="px-4 py-3 border-t border-border bg-muted/5">
                          <TagEditor
                            tags={(record as { tags?: string[] }).tags ?? []}
                            onChange={(next) => handleTagsChange(record.id, next)}
                          />
                        </div>
                        <div className="px-4 py-3 border-t border-border bg-muted/5 flex items-center justify-end gap-2 flex-wrap">
                          {isAuthenticated && record.impactResult && hoursLockedBy && (
                            <p className="text-xs text-muted-foreground mr-auto" data-testid={`text-hours-locked-${record.id}`}>
                              {approvedHoursText(hoursLockedBy)}
                            </p>
                          )}
                          {isAuthenticated && record.impactResult && !hoursLockedBy && (
                            <button
                              onClick={() => handleEditActivities(record)}
                              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-all"
                              style={{ borderColor: "#213547", color: "#213547" }}
                              data-testid={`button-edit-activities-${record.id}`}
                            >
                              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                              Edit activities
                            </button>
                          )}
                          {record.impactResult && (
                            <button
                              onClick={() => {
                                const lr = record as LocalRecord;
                                const histRecord: HistoryRecord = {
                                  impactResult: record.impactResult,
                                  // Empty when every activity was described in the user's own words.
                                  activities: lr.activities ?? [],
                                  region: lr.region ?? null,
                                  outwardCode: lr.outwardCode ?? null,
                                  lat: lr.lat ?? null,
                                  lng: lr.lng ?? null,
                                  entryDate: (record as { entryDate?: string | null }).entryDate ?? null,
                                  location: (record as { location?: HistoryRecord["location"] }).location ?? null,
                                };
                                loadFromRecord(histRecord);
                                // Tells the report this entry is already saved.
                                navigate(`/results?record=${encodeURIComponent(record.id)}`);
                              }}
                              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-all"
                              style={{ borderColor: "#213547", color: "#213547" }}
                            >
                              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                              View full report
                            </button>
                          )}
                          <button
                            onClick={() => handleDownloadPdf(record.id, record.period || record.name)}
                            disabled={downloadingPdfId === record.id}
                            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-all disabled:opacity-50"
                            style={{ borderColor: "var(--brand-orange)", color: "var(--brand-orange)" }}
                          >
                            <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                            {downloadingPdfId === record.id ? "Generating PDF…" : "Download Impact PDF"}
                          </button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </motion.div>
              );
            })}
          </div>
        </>
      )}

      {/* Reset All Modal */}
      <AnimatePresence>
        {showResetModal && (
          <motion.div
            key="reset-modal-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
            onClick={() => setShowResetModal(false)}
          >
            <motion.div
              key="reset-modal"
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ duration: 0.18 }}
              className="bg-white rounded-xl shadow-xl border border-border w-full max-w-sm mx-4 p-6"
              onClick={e => e.stopPropagation()}
            >
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5 text-destructive" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-foreground">Reset all history?</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">This will permanently delete all your history.</p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground mb-5">
                All {records.length} {records.length === 1 ? "record" : "records"} will be removed and cannot be recovered.
              </p>
              <div className="flex items-center gap-2 justify-end">
                <button
                  onClick={() => setShowResetModal(false)}
                  className="px-4 py-2 rounded-md border border-border text-xs font-medium hover:bg-muted/20 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleResetAll}
                  disabled={deleteAll.isPending}
                  className="px-4 py-2 rounded-md bg-destructive text-white text-xs font-medium hover:bg-destructive/90 transition-colors disabled:opacity-60"
                >
                  {deleteAll.isPending ? "Deleting…" : "Delete all records"}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
