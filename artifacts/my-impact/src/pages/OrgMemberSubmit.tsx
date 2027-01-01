import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { motion } from "framer-motion";
import {
  Building2, Search, Plus, Trash2, ArrowRight, ArrowLeft, Check, Loader2, ShieldCheck, Lock, AlertCircle, History, Undo2, Eye, Info, Camera, Clock,
} from "lucide-react";
import { useGetActivities, type ActivityItem } from "@workspace/api-client-react";
import { useMyOrg } from "@/lib/org-export";
import { useAuth } from "@/lib/auth-context";
import { ANALYTICS_EVENTS, track } from "@/lib/analytics";
import { NumberInput } from "@/components/ui/number-input";
import EvidenceLightbox, { type EvidenceLightboxData } from "@/components/EvidenceLightbox";
import { BASE } from "@/lib/api";
import { AttributionQuestion } from "@/components/AttributionQuestion";
import { attributionShare, othersCountOf, othersField } from "@/lib/attribution";


const SOMETHING_ELSE_ID = "something_else";

// Must match the server's attachment limits (api-server/src/routes/attachments.ts).
const EVIDENCE_MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const EVIDENCE_ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
]);
const EVIDENCE_ACCEPT = "image/jpeg,image/jpg,image/png,image/webp,image/gif,image/heic,image/heif";

interface SelectedLine {
  activityId: string;
  quantity: number;
  hoursPerYear: number;
  /** Other people who took part (0 = alone): the activity value is shared equally (lib/attribution.ts). */
  othersCount: number;
  hoursManual?: boolean;
  title: string;
  detail: string;
}

interface SessionCalc {
  hrsPerSession: number;
  sessionsPerWeek: number;
  weeksPerYear: number;
}

function todayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

type Step = "select" | "details" | "review" | "done";

interface MySubmissionLine {
  activityId: string;
  activityName: string;
  unit: string;
  quantity: number;
  hoursPerYear: number;
  othersCount?: number;
  title: string | null;
  detail: string | null;
}

interface SubmissionEvidence {
  id: number;
  url: string;
  mimeType: string;
}

interface MySubmission {
  recordId: number;
  name: string;
  period: string | null;
  totalHours: number;
  totalValue: number;
  submittedAt: string;
  activityCount: number;
  editableUntil?: string;
  canEdit?: boolean;
  verificationStatus?: "pending" | "approved" | "rejected";
  lines?: MySubmissionLine[];
  evidence?: SubmissionEvidence[];
}

function VerificationBadge({ status, recordId }: { status?: "pending" | "approved" | "rejected"; recordId: number }) {
  if (status === "approved") {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-green-50 text-green-700 border border-green-200" data-testid={`submission-status-${recordId}`}>
        <ShieldCheck className="w-3 h-3" /> Approved
      </span>
    );
  }
  if (status === "rejected") {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200" data-testid={`submission-status-${recordId}`}>
        Declined
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200" data-testid={`submission-status-${recordId}`}>
      <Clock className="w-3 h-3" /> Awaiting approval
    </span>
  );
}

function formatGBP(n: number): string {
  return `£${Math.round(n).toLocaleString("en-GB")}`;
}

/** The line's activity value: the member's equal share when others took part. */
function estimatedValue(act: ActivityItem, line: SelectedLine): number {
  const full = act.unit === "hour" ? line.hoursPerYear * act.valuePerUnit : line.quantity * act.valuePerUnit;
  return full * attributionShare(line.othersCount);
}

/** " ÷ 4 people" when the value is shared, otherwise nothing. */
function sharedSuffix(line: SelectedLine): string {
  const others = othersCountOf(line);
  return others > 0 ? ` ÷ ${(others + 1).toLocaleString("en-GB")} people` : "";
}

function unitSingular(unitLabel: string): string {
  if (unitLabel === "hours") return "hr";
  if (unitLabel === "miles") return "mile";
  if (unitLabel === "weeks per year") return "week";
  if (unitLabel === "people helped" || unitLabel === "people") return "person";
  if (unitLabel === "young people") return "young person";
  if (unitLabel === "children") return "child";
  if (unitLabel.endsWith("s") && unitLabel.length > 2) return unitLabel.slice(0, -1);
  return unitLabel;
}

function calcBreakdown(act: ActivityItem, line: SelectedLine): string {
  const rate = `£${act.valuePerUnit % 1 === 0 ? act.valuePerUnit.toFixed(0) : act.valuePerUnit.toFixed(2)}`;
  if (act.unit === "hour") {
    return `${line.hoursPerYear.toLocaleString("en-GB")} hrs × ${rate}/hr${sharedSuffix(line)}`;
  }
  const sing = unitSingular(act.unitLabel);
  return `${line.quantity.toLocaleString("en-GB")} ${act.unitLabel} × ${rate}/${sing}${sharedSuffix(line)}`;
}

// One empty list for "no data yet", so memos don't recompute every render.
const NO_ITEMS: never[] = [];

export default function OrgMemberSubmit() {
  const [, setLocation] = useLocation();
  const { user, isLoading: authLoading } = useAuth();
  const { data: orgData, isLoading: orgLoading } = useMyOrg();
  const { data: activitiesData, isLoading: actsLoading } = useGetActivities();

  const [step, setStep] = useState<Step>("select");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [lines, setLines] = useState<Record<string, SelectedLine>>({});
  const [activityDate, setActivityDate] = useState<string>(todayIso);
  const [saveToPersonal, setSaveToPersonal] = useState(false);
  const [sessionCalcs, setSessionCalcs] = useState<Record<string, SessionCalc>>({});
  const [openCalcs, setOpenCalcs] = useState<Record<string, boolean>>({});
  const [openProxyTooltip, setOpenProxyTooltip] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [createdRecordId, setCreatedRecordId] = useState<number | null>(null);
  const [submittedStatus, setSubmittedStatus] = useState<"pending" | "approved" | null>(null);
  const [mySubs, setMySubs] = useState<MySubmission[] | null>(null);
  const [mySubsError, setMySubsError] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  const [withdrawn, setWithdrawn] = useState(false);
  const [detailsAttempted, setDetailsAttempted] = useState(false);

  // Evidence uploads (org evidence policy). Uploaded before submission via
  // purpose=org-evidence, then linked to the record by the server.
  const [evidence, setEvidence] = useState<Array<{ id: number; name: string }>>([]);
  const [evidenceUploading, setEvidenceUploading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);

  // Editing / withdrawing a past submission from the history list.
  const [editingSubId, setEditingSubId] = useState<number | null>(null);
  const [lightbox, setLightbox] = useState<EvidenceLightboxData | null>(null);
  const [editLines, setEditLines] = useState<MySubmissionLine[]>([]);
  const [editSaving, setEditSaving] = useState(false);
  const [historyConfirmId, setHistoryConfirmId] = useState<number | null>(null);
  const [historyReason, setHistoryReason] = useState("");
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  useEffect(() => {
    track(ANALYTICS_EVENTS.ORG_MEMBER_SUBMIT_STARTED);
  }, []);

  const loadMySubs = useCallback(async () => {
    try {
      const res = await fetch(`${BASE}/api/org/my-submissions`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load your submissions");
      const data = await res.json();
      setMySubs(Array.isArray(data?.submissions) ? data.submissions : []);
      setMySubsError(null);
    } catch (err) {
      setMySubsError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    if (!user || !orgData?.org) return;
    loadMySubs();
  }, [user, orgData?.org, loadMySubs]);

  const activities = activitiesData?.activities ?? NO_ITEMS;
  const categories = activitiesData?.categories ?? [];
  const activitiesById = useMemo(() => {
    const m = new Map<string, ActivityItem>();
    for (const a of activities) m.set(a.id, a);
    return m;
  }, [activities]);

  const filtered = useMemo(() => {
    let list = activities;
    if (categoryFilter) list = list.filter(a => a.category === categoryFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(a => a.name.toLowerCase().includes(q) || a.category.toLowerCase().includes(q));
    }
    return list;
  }, [activities, categoryFilter, search]);

  const selectedIds = Object.keys(lines);
  const orderedSelected: SelectedLine[] = selectedIds.map(id => lines[id]);

  const hoursWarnings = useMemo(() => {
    const out: { activityId: string; name: string; hoursPerYear: number; reason: "high" | "zero" }[] = [];
    for (const line of orderedSelected) {
      const def = activitiesById.get(line.activityId);
      const name = line.activityId === SOMETHING_ELSE_ID
        ? (line.title || "Something else")
        : (def?.name ?? line.activityId);
      if (line.hoursPerYear > 2000) {
        out.push({ activityId: line.activityId, name, hoursPerYear: line.hoursPerYear, reason: "high" });
      } else if (line.hoursPerYear === 0) {
        out.push({ activityId: line.activityId, name, hoursPerYear: line.hoursPerYear, reason: "zero" });
      }
    }
    return out;
  }, [orderedSelected, activitiesById]);

  const totals = useMemo(() => {
    let value = 0;
    let hours = 0;
    for (const line of orderedSelected) {
      const def = activitiesById.get(line.activityId);
      if (def) value += estimatedValue(def, line);
      hours += line.hoursPerYear;
    }
    return { value, hours };
  }, [orderedSelected, activitiesById]);

  const somethingElseMissingTitle = SOMETHING_ELSE_ID in lines && !lines[SOMETHING_ELSE_ID]?.title?.trim();

  function toggleSelect(activityId: string) {
    setLines(prev => {
      const next = { ...prev };
      if (next[activityId]) {
        delete next[activityId];
      } else {
        if (activityId === SOMETHING_ELSE_ID) {
          next[activityId] = {
            activityId: SOMETHING_ELSE_ID,
            quantity: 0,
            hoursPerYear: 0,
            othersCount: 0,
            title: "",
            detail: "",
          };
        } else {
          const act = activitiesById.get(activityId);
          if (!act) return prev;
          const isHourly = act.unit === "hour";
          next[activityId] = {
            activityId,
            quantity: isHourly ? 0 : act.defaultQuantity,
            hoursPerYear: isHourly ? act.defaultQuantity : 0,
            othersCount: 0,
            title: "",
            detail: "",
          };
        }
      }
      return next;
    });
  }

  function updateLine(id: string, patch: Partial<SelectedLine>) {
    setLines(prev => {
      const cur = prev[id];
      if (!cur) return prev;
      return { ...prev, [id]: { ...cur, ...patch } };
    });
  }

  function removeLine(id: string) {
    setLines(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function updateSessionCalc(id: string, patch: Partial<SessionCalc>) {
    setSessionCalcs(prev => {
      const cur = prev[id] ?? { hrsPerSession: 2, sessionsPerWeek: 1, weeksPerYear: 48 };
      return { ...prev, [id]: { ...cur, ...patch } };
    });
  }

  function startEditSub(s: MySubmission) {
    setHistoryError(null);
    setHistoryConfirmId(null);
    setEditingSubId(s.recordId);
    setEditLines((s.lines ?? []).map(l => ({ ...l })));
  }

  function updateEditLine(idx: number, patch: Partial<MySubmissionLine>) {
    setEditLines(prev => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  }

  async function saveEditSub(recordId: number) {
    setHistoryError(null);
    setEditSaving(true);
    try {
      const res = await fetch(`${BASE}/api/org/member-submissions/${recordId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          activities: editLines.map(l => ({
            activityId: l.activityId,
            quantity: l.quantity,
            hoursPerYear: l.hoursPerYear,
            ...othersField(l),
            title: l.title,
            detail: l.detail,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to update submission.");
      setEditingSubId(null);
      setEditLines([]);
      await loadMySubs();
    } catch (err) {
      setHistoryError((err as Error).message);
    } finally {
      setEditSaving(false);
    }
  }

  async function withdrawHistorySub(recordId: number) {
    setHistoryError(null);
    setHistoryBusy(true);
    try {
      const res = await fetch(`${BASE}/api/org/member-submissions/${recordId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ reason: historyReason.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to withdraw submission.");
      setHistoryConfirmId(null);
      setHistoryReason("");
      await loadMySubs();
    } catch (err) {
      setHistoryError((err as Error).message);
    } finally {
      setHistoryBusy(false);
    }
  }

  async function withdrawSubmission() {
    if (createdRecordId == null) return;
    setWithdrawError(null);
    setWithdrawing(true);
    try {
      const res = await fetch(`${BASE}/api/org/member-submissions/${createdRecordId}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to withdraw submission.");
      setWithdrawn(true);
    } catch (err) {
      setWithdrawError((err as Error).message);
    } finally {
      setWithdrawing(false);
    }
  }

  async function uploadEvidence(file: File) {
    setEvidenceError(null);
    if (file.size > EVIDENCE_MAX_FILE_BYTES) {
      setEvidenceError(`"${file.name}" is too big (${(file.size / (1024 * 1024)).toFixed(1)} MB). Photos must be 10 MB or smaller.`);
      return;
    }
    if (!EVIDENCE_ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
      setEvidenceError(`"${file.name}" isn't a supported photo type. Please use a JPEG, PNG, WebP, GIF, HEIC or HEIF image.`);
      return;
    }
    setEvidenceUploading(true);
    try {
      const urlRes = await fetch(`${BASE}/api/attachments/upload-url`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ mimeType: file.type, byteSize: file.size, kind: "photo", purpose: "org-evidence" }),
      });
      const urlData = await urlRes.json().catch(() => ({}));
      if (!urlRes.ok) throw new Error((urlData as { error?: string }).error ?? "Could not start the upload.");
      const { uploadUrl, storageKey } = urlData as { uploadUrl: string; storageKey: string };

      const putRes = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      if (!putRes.ok) throw new Error("Upload failed. Please try again.");

      const regRes = await fetch(`${BASE}/api/attachments/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ storageKey, kind: "photo", purpose: "org-evidence" }),
      });
      const regData = await regRes.json().catch(() => ({}));
      if (!regRes.ok) throw new Error((regData as { error?: string }).error ?? "Could not save the photo.");
      const id = parseInt(String((regData as { id?: string }).id), 10);
      if (!Number.isFinite(id)) throw new Error("Could not save the photo.");
      setEvidence(prev => [...prev, { id, name: file.name }]);
    } catch (err) {
      setEvidenceError((err as Error).message);
    } finally {
      setEvidenceUploading(false);
    }
  }

  async function submit() {
    if (orderedSelected.length === 0) return;
    setSubmitError(null);
    setSubmitting(true);
    try {
      const dateLabel = new Date(activityDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
      const res = await fetch(`${BASE}/api/org/member-submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          name: `Activities on ${dateLabel}`,
          activityDate,
          saveToPersonal,
          evidenceAttachmentIds: evidence.map(e => e.id),
          activities: orderedSelected.map(l => ({
            activityId: l.activityId,
            quantity: l.quantity,
            hoursPerYear: l.hoursPerYear,
            ...othersField(l),
            title: l.title.trim() || null,
            detail: l.detail.trim() || null,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Submission failed.");
      setCreatedRecordId(data?.record?.id ?? null);
      setSubmittedStatus(data?.record?.verificationStatus === "pending" ? "pending" : "approved");
      setWithdrawn(false);
      setWithdrawError(null);
      setStep("done");
      loadMySubs();
    } catch (err) {
      setSubmitError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  if (authLoading || orgLoading) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-16 flex justify-center">
        <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <p className="text-base font-semibold mb-2">Please log in to create an organisation submission.</p>
        <Link href="/login" className="text-primary underline">Log in</Link>
      </div>
    );
  }

  if (!orgData?.org) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <p className="text-base font-semibold mb-2">You're not connected to an organisation yet.</p>
        <p className="text-sm text-muted-foreground mb-4">Join your organisation first to create or share an organisation submission.</p>
        <Link href="/org" className="text-primary underline">Go to the organisation portal</Link>
      </div>
    );
  }

  const orgName = orgData.org.name;
  const evidencePolicy = orgData.org.evidencePolicy ?? "optional";

  return (
    <>
    <div className="max-w-4xl mx-auto px-4 py-8" data-testid="org-member-submit-root">
      <div className="flex items-start gap-3 mb-2">
        <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center shrink-0">
          <Building2 className="w-5 h-5 text-primary" />
        </div>
        <div>
          <h1 className="text-2xl font-display font-semibold text-foreground">Create a new organisation submission</h1>
          <p className="text-sm text-muted-foreground">
            Only use this for activities you haven't recorded yet. To avoid duplicate entry, if the activity is already in your personal history, use "Review & share a saved record" instead.
          </p>
        </div>
      </div>

      <div className="mb-6 mt-4 space-y-3">
        <p className="text-sm font-semibold text-foreground">What would you like to do?</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Link href="/log" className="block p-4 border border-border rounded-xl hover:border-primary/50 transition-colors bg-white">
            <p className="text-sm font-semibold text-foreground mb-1">Record for yourself</p>
            <p className="text-xs text-muted-foreground">Record an activity in your personal history first.</p>
          </Link>
          <Link href="/history" className="block p-4 border border-border rounded-xl hover:border-primary/50 transition-colors bg-white">
            <p className="text-sm font-semibold text-foreground mb-1">Review & share a saved record</p>
            <p className="text-xs text-muted-foreground">Send activities you've already recorded to {orgName}.</p>
          </Link>
          <div className="block p-4 border-2 border-primary rounded-xl bg-primary/5 relative">
            <div className="absolute top-2 right-2 flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-primary"></span>
            </div>
            <p className="text-sm font-semibold text-primary mb-1">Create a new organisation submission</p>
            <p className="text-xs text-primary/80">Submit directly to {orgName} (only for new activities).</p>
          </div>
        </div>
      </div>

      <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-2.5 mb-5 text-xs text-amber-900 flex items-start gap-2">
        <ShieldCheck className="w-3.5 h-3.5 mt-0.5 shrink-0" />
        <span>
          Activities only. Actions, donations, and custom activities aren't included in this org submission flow.
          Use the personal wizard if you'd like to log those for yourself.
        </span>
      </div>

      <div className="flex items-center gap-2 mb-6 text-xs text-muted-foreground" data-testid="member-submit-stepper">
        <span className={step === "select" ? "font-semibold text-foreground" : ""}>1. Choose activities</span>
        <ArrowRight className="w-3 h-3" />
        <span className={step === "details" ? "font-semibold text-foreground" : ""}>2. Add submission details</span>
        <ArrowRight className="w-3 h-3" />
        <span className={step === "review" || step === "done" ? "font-semibold text-foreground" : ""}>3. Review &amp; send</span>
      </div>

      {step === "select" && mySubs && mySubs.length > 0 && (
        <div className="bg-white border border-border rounded-xl p-4 mb-4" data-testid="my-submissions-recent">
          <div className="flex items-center gap-2 mb-3">
            <History className="w-4 h-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">Your recent submissions to {orgName}</h3>
            <span className="text-[10px] font-medium text-muted-foreground">({mySubs.length})</span>
          </div>
          <ul className="divide-y divide-border max-h-96 overflow-y-auto">
            {mySubs.slice(0, 10).map(s => (
              <li
                key={s.recordId}
                className="py-2 text-sm"
                data-testid={`my-submission-${s.recordId}`}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <p className="font-medium text-foreground truncate">
                        {s.period || s.name}
                      </p>
                      <VerificationBadge status={s.verificationStatus} recordId={s.recordId} />
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {new Date(s.submittedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                      {" · "}
                      {s.activityCount} activit{s.activityCount === 1 ? "y" : "ies"}
                      {" · "}
                      {Math.round(s.totalHours).toLocaleString("en-GB")} hrs
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <p className="text-xs font-semibold tabular-nums">{formatGBP(s.totalValue)}</p>
                    {s.canEdit && editingSubId !== s.recordId && (
                      <>
                        <button
                          type="button"
                          onClick={() => startEditSub(s)}
                          className="text-[11px] font-medium text-primary hover:underline"
                          data-testid={`edit-my-submission-${s.recordId}`}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => { setEditingSubId(null); setHistoryConfirmId(s.recordId); setHistoryReason(""); setHistoryError(null); }}
                          className="text-[11px] font-medium text-red-600 hover:underline"
                          data-testid={`withdraw-my-submission-${s.recordId}`}
                        >
                          Withdraw
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {(s.evidence?.length ?? 0) > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5" data-testid={`my-submission-evidence-${s.recordId}`}>
                    <span className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">Evidence</span>
                    {s.evidence!.map(ev => (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => setLightbox({
                          url: `${BASE}${ev.url}`,
                          activityLabel: s.period || s.name,
                          dateLabel: new Date(s.submittedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }),
                        })}
                        className="block w-10 h-10 rounded-md border border-border overflow-hidden hover:ring-2 hover:ring-primary/40 transition-shadow cursor-pointer"
                        title="View evidence photo"
                        data-testid={`my-submission-evidence-thumb-${ev.id}`}
                      >
                        <img
                          src={`${BASE}${ev.url}`}
                          alt="Evidence attachment"
                          className="w-full h-full object-cover"
                          loading="lazy"
                        />
                      </button>
                    ))}
                  </div>
                )}

                {s.canEdit && editingSubId !== s.recordId && historyConfirmId !== s.recordId && (
                  <p className="text-[10px] text-muted-foreground mt-0.5">
                    You can fix or withdraw this until {new Date(s.editableUntil ?? s.submittedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.
                  </p>
                )}

                {historyConfirmId === s.recordId && (
                  <div className="mt-2 bg-red-50 border border-red-200 rounded-lg p-3" data-testid={`withdraw-confirm-${s.recordId}`}>
                    <p className="text-xs text-red-800 mb-2">Withdraw this submission? It will be removed from {orgName}'s totals.</p>
                    <input
                      type="text"
                      value={historyReason}
                      onChange={e => setHistoryReason(e.target.value)}
                      placeholder="Reason (optional, e.g. sent by mistake)"
                      maxLength={500}
                      disabled={historyBusy}
                      className="w-full text-xs border border-red-200 rounded-md px-2 py-1.5 mb-2 bg-white outline-none"
                      data-testid={`withdraw-my-reason-${s.recordId}`}
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => withdrawHistorySub(s.recordId)}
                        disabled={historyBusy}
                        className="text-[11px] font-semibold bg-red-600 text-white rounded-md px-2.5 py-1.5 disabled:opacity-60"
                        data-testid={`confirm-withdraw-my-${s.recordId}`}
                      >
                        {historyBusy ? "Withdrawing…" : "Yes, withdraw"}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setHistoryConfirmId(null); setHistoryReason(""); setHistoryError(null); }}
                        disabled={historyBusy}
                        className="text-[11px] font-medium text-foreground border border-border rounded-md px-2.5 py-1.5"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {editingSubId === s.recordId && (
                  <div className="mt-2 bg-muted/20 border border-border rounded-lg p-3" data-testid={`edit-my-submission-form-${s.recordId}`}>
                    <p className="text-xs text-muted-foreground mb-2">Fix the numbers below — your organisation's totals will update automatically.</p>
                    <ul className="space-y-2">
                      {editLines.map((l, idx) => {
                        const usesHours = l.unit === "hour" || l.activityId === SOMETHING_ELSE_ID;
                        return (
                          <li key={idx} className="flex items-center justify-between gap-2">
                            <span className="text-xs text-foreground truncate">{l.activityName}</span>
                            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground shrink-0">
                              <NumberInput
                                min={0}
                                value={usesHours ? l.hoursPerYear : l.quantity}
                                onChange={e => {
                                  const v = Math.max(0, Number(e.target.value) || 0);
                                  updateEditLine(idx, usesHours ? { hoursPerYear: v } : { quantity: v });
                                }}
                                disabled={editSaving}
                                className="w-20 text-xs border border-border rounded-md px-2 py-1 bg-white outline-none tabular-nums"
                                data-testid={`edit-line-${s.recordId}-${idx}`}
                              />
                              {usesHours ? "hrs" : "qty"}
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                    <div className="flex gap-2 mt-3">
                      <button
                        type="button"
                        onClick={() => saveEditSub(s.recordId)}
                        disabled={editSaving}
                        className="text-[11px] font-semibold bg-primary text-white rounded-md px-2.5 py-1.5 disabled:opacity-60"
                        data-testid={`save-edit-my-${s.recordId}`}
                      >
                        {editSaving ? "Saving…" : "Save changes"}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setEditingSubId(null); setEditLines([]); setHistoryError(null); }}
                        disabled={editSaving}
                        className="text-[11px] font-medium text-foreground border border-border rounded-md px-2.5 py-1.5"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {historyError && (
            <p className="mt-2 text-xs text-red-600" data-testid="my-submissions-action-error">{historyError}</p>
          )}
          {mySubs.length > 10 && (
            <p className="mt-2 text-[11px] text-muted-foreground">Showing your 10 most recent submissions.</p>
          )}
        </div>
      )}

      {step === "select" && mySubsError && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 mb-4 text-xs text-red-700" data-testid="my-submissions-error">
          Couldn't load your past submissions. {mySubsError}
        </div>
      )}

      {step === "select" && (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
          <div className="bg-white border border-border rounded-xl p-4 mb-4">
            <div className="flex items-center gap-2 mb-3">
              <Search className="w-4 h-4 text-muted-foreground" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search activities…"
                className="flex-1 text-sm outline-none bg-transparent"
                data-testid="member-submit-search"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setCategoryFilter(null)}
                className={`text-[11px] px-2 py-1 rounded-full border ${categoryFilter === null ? "bg-primary text-white border-primary" : "border-border text-foreground hover:bg-muted/30"}`}
              >
                All
              </button>
              {categories.map(c => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCategoryFilter(c === categoryFilter ? null : c)}
                  className={`text-[11px] px-2 py-1 rounded-full border ${categoryFilter === c ? "bg-primary text-white border-primary" : "border-border text-foreground hover:bg-muted/30"}`}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>

          {actsLoading ? (
            <div className="py-12 flex justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
            </div>
          ) : (
            <div className="bg-white border border-border rounded-xl overflow-hidden">
              <ul className="divide-y divide-border max-h-[480px] overflow-y-auto">
                {filtered.map(a => {
                  const isSelected = !!lines[a.id];
                  return (
                    <li key={a.id}>
                      <button
                        type="button"
                        onClick={() => toggleSelect(a.id)}
                        className={`w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-muted/20 transition-colors ${isSelected ? "bg-primary/5" : ""}`}
                        data-testid={`member-submit-activity-${a.id}`}
                      >
                        <div className={`w-5 h-5 rounded border-2 flex items-center justify-center shrink-0 ${isSelected ? "bg-primary border-primary" : "border-border"}`}>
                          {isSelected && <Check className="w-3 h-3 text-white" />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-foreground truncate">{a.name}</p>
                          <p className="text-[11px] text-muted-foreground truncate">{a.category} · {a.unitLabel}</p>
                        </div>
                      </button>
                    </li>
                  );
                })}
                {filtered.length === 0 && (
                  <li className="px-4 py-8 text-center text-sm text-muted-foreground">No activities match your filter.</li>
                )}
              </ul>

              {/* Something else — always visible at the bottom */}
              <div className="border-t border-border">
                {(() => {
                  const isSelected = !!lines[SOMETHING_ELSE_ID];
                  const line = lines[SOMETHING_ELSE_ID];
                  return (
                    <div className={`${isSelected ? "bg-muted/10" : ""}`}>
                      <button
                        type="button"
                        onClick={() => toggleSelect(SOMETHING_ELSE_ID)}
                        className={`w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-muted/20 transition-colors ${isSelected ? "bg-muted/5" : ""}`}
                        data-testid="member-submit-activity-something-else"
                      >
                        <div className={`w-5 h-5 rounded border-2 flex items-center justify-center shrink-0 ${isSelected ? "bg-primary border-primary" : "border-dashed border-border"}`}>
                          {isSelected ? <Check className="w-3 h-3 text-white" /> : <Plus className="w-3 h-3 text-muted-foreground" />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-foreground">Something else</p>
                          <p className="text-[11px] text-muted-foreground">Describe your own activity</p>
                        </div>
                      </button>
                      {isSelected && line && (
                        <div className="px-4 pb-3">
                          <input
                            type="text"
                            value={line.title}
                            onChange={e => updateLine(SOMETHING_ELSE_ID, { title: e.target.value })}
                            maxLength={120}
                            placeholder="Describe what you did"
                            className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:border-primary"
                            data-testid="member-submit-something-else-title"
                            onClick={e => e.stopPropagation()}
                          />
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          )}

          <div className="mt-6 flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              {selectedIds.length === 0 ? "Pick at least one activity to continue." : `${selectedIds.length} activit${selectedIds.length === 1 ? "y" : "ies"} selected`}
            </p>
            <button
              type="button"
              onClick={() => setStep("details")}
              disabled={selectedIds.length === 0}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-white text-sm font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50"
              data-testid="member-submit-next-details"
            >
              Next <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </motion.div>
      )}

      {step === "details" && (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-3">
          <div className="bg-white border border-border rounded-xl p-4">
            <label className="block text-xs font-medium text-foreground mb-1.5">
              Date of activity
            </label>
            <input
              type="date"
              value={activityDate}
              onChange={e => setActivityDate(e.target.value || todayIso())}
              max={todayIso()}
              className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:border-primary"
              data-testid="member-submit-activity-date"
            />
          </div>

          {orderedSelected.map(line => {
            const def = activitiesById.get(line.activityId);
            const isSomethingElse = line.activityId === SOMETHING_ELSE_ID;
            const isHourly = isSomethingElse ? true : (def?.unit === "hour");

            return (
              <div key={line.activityId} className="bg-white border border-border rounded-xl p-4" data-testid={`member-submit-line-${line.activityId}`}>
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="min-w-0">
                    {isSomethingElse ? (
                      <>
                        <p className="text-sm font-semibold text-foreground">Something else</p>
                        <p className="text-[11px] text-muted-foreground">Custom activity</p>
                      </>
                    ) : (
                      <>
                        <p className="text-sm font-semibold text-foreground">{def?.name}</p>
                        <p className="text-[11px] text-muted-foreground">{def?.category} · {def?.unitLabel}</p>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => removeLine(line.activityId)}
                    className="text-muted-foreground hover:text-red-600"
                    aria-label="Remove activity"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                {isSomethingElse ? (
                  <>
                    <div className="mb-2">
                      <label className="block text-[11px] font-medium text-foreground mb-1">
                        What did you do?
                      </label>
                      <textarea
                        value={line.title}
                        onChange={e => {
                          updateLine(line.activityId, { title: e.target.value });
                          if (e.target.value.trim()) setDetailsAttempted(false);
                        }}
                        maxLength={500}
                        rows={2}
                        placeholder="e.g. Helped serve lunch to 40 older residents at the community centre"
                        className={`w-full px-3 py-2 rounded-lg border text-sm focus:outline-none resize-y ${detailsAttempted && !line.title.trim() ? "border-red-400 focus:border-red-400" : "border-border focus:border-primary"}`}
                        data-testid={`member-submit-detail-${line.activityId}`}
                      />
                      {detailsAttempted && !line.title.trim() ? (
                        <p className="mt-1 text-[11px] text-red-600 flex items-center gap-1" data-testid="member-submit-something-else-error">
                          <AlertCircle className="w-3 h-3 shrink-0" /> Please describe what you did
                        </p>
                      ) : (
                        <p className="mt-1 text-[11px] text-muted-foreground">This is what your manager will see in the activity feed.</p>
                      )}
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Hours spent</label>
                      <NumberInput
                        min={0}
                        step={0.5}
                        value={line.hoursPerYear || ""}
                        onChange={e => updateLine(line.activityId, { hoursPerYear: Number(e.target.value) || 0 })}
                        className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:border-primary"
                        data-testid={`member-submit-hours-${line.activityId}`}
                      />
                    </div>
                  </>
                ) : def ? (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                      {isHourly ? (
                        <div>
                          <label className="block text-[11px] font-medium text-foreground mb-1">Hours</label>
                          <NumberInput
                            min={0}
                            step={1}
                            value={line.hoursPerYear || ""}
                            onChange={e => updateLine(line.activityId, { hoursPerYear: Number(e.target.value) || 0 })}
                            className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:border-primary"
                            data-testid={`member-submit-hours-${line.activityId}`}
                          />
                        </div>
                      ) : (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-foreground mb-1">{def.unitLabel || "Quantity"}</label>
                            <NumberInput
                              min={0}
                              step={1}
                              value={line.quantity || ""}
                              onChange={e => updateLine(line.activityId, { quantity: Number(e.target.value) || 0 })}
                              className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:border-primary"
                              data-testid={`member-submit-quantity-${line.activityId}`}
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-foreground mb-1">
                              Hours
                              {!line.hoursManual && <span className="text-muted-foreground font-normal"> (auto)</span>}
                            </label>
                            <NumberInput
                              min={0}
                              step={1}
                              value={line.hoursPerYear || ""}
                              onChange={e => updateLine(line.activityId, { hoursPerYear: Number(e.target.value) || 0, hoursManual: true })}
                              className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:border-primary"
                              data-testid={`member-submit-hours-${line.activityId}`}
                            />
                          </div>
                        </>
                      )}
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Title <span className="text-muted-foreground">(optional)</span></label>
                        <input
                          type="text"
                          value={line.title}
                          onChange={e => updateLine(line.activityId, { title: e.target.value })}
                          maxLength={120}
                          placeholder="Short label"
                          className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:border-primary"
                          data-testid={`member-submit-title-${line.activityId}`}
                        />
                      </div>
                    </div>

                    <div className="mb-3">
                      <AttributionQuestion
                        id={`member-submit-${line.activityId}`}
                        value={line.othersCount}
                        onChange={n => updateLine(line.activityId, { othersCount: n })}
                        compact
                      />
                    </div>

                    {/* Live estimated value with formula */}
                    <div className="mb-3 px-3 py-2 rounded-lg bg-primary/5 border border-primary/10 text-xs flex items-center gap-1.5 flex-wrap" data-testid={`member-submit-formula-${line.activityId}`}>
                      <span className="text-muted-foreground">≈</span>
                      <span className="font-semibold text-foreground">{formatGBP(estimatedValue(def, line))}</span>
                      <span className="text-muted-foreground">·</span>
                      <span className="text-muted-foreground tabular-nums">{calcBreakdown(def, line)}</span>
                    </div>

                    {!isHourly && (() => {
                      const calc = sessionCalcs[line.activityId] ?? { hrsPerSession: 2, sessionsPerWeek: 1, weeksPerYear: 48 };
                      const isOpen = !!openCalcs[line.activityId];
                      return (
                        <div className="mb-3">
                          <button
                            type="button"
                            onClick={() => setOpenCalcs(o => ({ ...o, [line.activityId]: !o[line.activityId] }))}
                            className="text-[11px] font-medium text-primary hover:underline"
                            data-testid={`member-submit-calc-toggle-${line.activityId}`}
                          >
                            {isOpen ? "Hide session calculator" : "Use session calculator (weekly shifts)"}
                          </button>
                          {isOpen && (
                            <div className="mt-2 bg-muted/30 border border-border rounded-md p-3 space-y-2" data-testid={`member-submit-calc-${line.activityId}`}>
                              <p className="text-xs font-medium text-muted-foreground">Estimate annual hours from a regular shift</p>
                              <div className="flex flex-wrap items-center gap-2 text-sm">
                                <NumberInput min="0.5" step="0.5"
                                  value={calc.hrsPerSession}
                                  onChange={e => updateSessionCalc(line.activityId, { hrsPerSession: Number(e.target.value) || 0 })}
                                  className="bg-white w-16 p-1.5 rounded border border-border text-sm font-semibold text-center focus:border-primary outline-none"
                                  data-testid={`member-submit-calc-hrs-${line.activityId}`}
                                />
                                <span className="text-muted-foreground text-xs">hrs/session ×</span>
                                <NumberInput min="1"
                                  value={calc.sessionsPerWeek}
                                  onChange={e => updateSessionCalc(line.activityId, { sessionsPerWeek: Number(e.target.value) || 0 })}
                                  className="bg-white w-14 p-1.5 rounded border border-border text-sm font-semibold text-center focus:border-primary outline-none"
                                  data-testid={`member-submit-calc-sessions-${line.activityId}`}
                                />
                                <span className="text-muted-foreground text-xs">/week ×</span>
                                <NumberInput min="1" max="52"
                                  value={calc.weeksPerYear}
                                  onChange={e => updateSessionCalc(line.activityId, { weeksPerYear: Number(e.target.value) || 0 })}
                                  className="bg-white w-14 p-1.5 rounded border border-border text-sm font-semibold text-center focus:border-primary outline-none"
                                  data-testid={`member-submit-calc-weeks-${line.activityId}`}
                                />
                                <span className="text-muted-foreground text-xs">weeks =</span>
                                <span className="font-bold text-foreground text-sm">
                                  {Math.max(1, Math.round(calc.hrsPerSession * calc.sessionsPerWeek * calc.weeksPerYear))} hrs/yr
                                </span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Detail <span className="text-muted-foreground">(optional)</span></label>
                      <textarea
                        value={line.detail}
                        onChange={e => updateLine(line.activityId, { detail: e.target.value })}
                        maxLength={500}
                        rows={2}
                        placeholder="e.g. Helped serve lunch to 40 older residents at the community centre"
                        className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none resize-y focus:border-primary"
                        data-testid={`member-submit-detail-${line.activityId}`}
                      />
                      <p className="mt-1 text-[11px] text-muted-foreground">This is what your manager will see in the activity feed.</p>
                    </div>
                  </>
                ) : null}
              </div>
            );
          })}

          {orderedSelected.length === 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900">
              No activities selected. Go back and pick at least one.
            </div>
          )}

          {/* Add to personal checkbox */}
          <div className="bg-white border border-border rounded-xl p-4">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={saveToPersonal}
                onChange={e => setSaveToPersonal(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-border text-primary cursor-pointer"
                data-testid="member-submit-save-to-personal"
              />
              <span className="text-sm text-foreground">Record for yourself as well</span>
            </label>
          </div>

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={() => setStep("select")}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="w-4 h-4" /> Back
            </button>
            <button
              type="button"
              onClick={() => {
                if (somethingElseMissingTitle) {
                  setDetailsAttempted(true);
                  return;
                }
                setStep("review");
              }}
              disabled={orderedSelected.length === 0 || hoursWarnings.some(w => w.reason === "zero") || (detailsAttempted && somethingElseMissingTitle)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-white text-sm font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50"
              data-testid="member-submit-next-review"
            >
              Review <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </motion.div>
      )}

      {step === "review" && (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
          <div className="bg-white border border-border rounded-xl p-5 mb-4">
            <h3 className="text-sm font-semibold text-foreground mb-1">You're sharing this with {orgName}</h3>
            <p className="text-xs text-muted-foreground mb-4">
              These activities will be added to your organisation's totals straight away, no manager approval needed.
            </p>

            <div className="space-y-2 mb-5">
              {[
                { shared: true, label: `${orderedSelected.length} activit${orderedSelected.length === 1 ? "y" : "ies"} you've completed` },
                { shared: true, label: "Hours you entered" },
                { shared: true, label: "Optional descriptions" },
                { shared: true, label: `Estimated social value (~${formatGBP(totals.value)})` },
                { shared: false, label: "Your personal journal entries" },
                { shared: false, label: "Activities you log only for yourself" },
                { shared: false, label: "Donations or actions (not part of this flow)" },
              ].map(item => (
                <div key={item.label} className="flex items-center gap-2.5 text-sm">
                  <div className={`shrink-0 w-5 h-5 rounded-full flex items-center justify-center ${item.shared ? "bg-green-100" : "bg-red-50"}`}>
                    {item.shared
                      ? <Check className="w-3 h-3 text-green-600" />
                      : <Lock className="w-2.5 h-2.5 text-red-400" />}
                  </div>
                  <span className="text-foreground">
                    <span className="font-semibold mr-1">{item.shared ? "Shared:" : "Not shared:"}</span>{item.label}
                  </span>
                </div>
              ))}
            </div>

            <div className="border-t border-border pt-4">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">Summary</p>
              <div className="grid grid-cols-3 gap-3 text-sm mb-4">
                <div>
                  <p className="text-xs text-muted-foreground">Activities</p>
                  <p className="text-lg font-bold text-foreground">{orderedSelected.length}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Hours</p>
                  <p className="text-lg font-bold text-foreground">{Math.round(totals.hours).toLocaleString("en-GB")}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Est. social value</p>
                  <p className="text-lg font-bold text-foreground">{formatGBP(totals.value)}</p>
                </div>
              </div>
              <ul className="divide-y divide-border border border-border rounded-lg overflow-hidden">
                {orderedSelected.map(l => {
                  const def = activitiesById.get(l.activityId);
                  const isSomethingElse = l.activityId === SOMETHING_ELSE_ID;
                  const displayName = isSomethingElse ? (l.title || "Something else") : (def?.name ?? l.activityId);
                  const displayDetail = isSomethingElse ? null : l.detail;
                  const proxyOpen = openProxyTooltip === l.activityId;
                  return (
                    <li key={l.activityId} className="px-3 py-2 text-sm">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p className="font-medium text-foreground truncate">{displayName}</p>
                            {isSomethingElse && (
                              <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border">Custom</span>
                            )}
                          </div>
                          <p className="text-[11px] text-muted-foreground truncate">
                            {isSomethingElse
                              ? `${l.hoursPerYear} hrs`
                              : def?.unit === "hour"
                                ? `${l.hoursPerYear} hrs`
                                : `${l.quantity} ${def?.unitLabel} · ${l.hoursPerYear} hrs`}
                            {displayDetail && ` · ${displayDetail.length > 60 ? displayDetail.slice(0, 60) + "…" : displayDetail}`}
                          </p>
                          {!isSomethingElse && def && (
                            <p className="text-[11px] text-muted-foreground tabular-nums mt-0.5">
                              {calcBreakdown(def, l)}
                              {def.proxy && (
                                <button
                                  type="button"
                                  onClick={() => setOpenProxyTooltip(proxyOpen ? null : l.activityId)}
                                  className="ml-1.5 inline-flex items-center align-middle text-muted-foreground/60 hover:text-muted-foreground transition-colors"
                                  aria-label="View proxy source"
                                >
                                  <Info className="w-3 h-3" />
                                </button>
                              )}
                            </p>
                          )}
                          {proxyOpen && def?.proxy && (
                            <div className="mt-1.5 px-2.5 py-2 rounded-md bg-muted/50 border border-border text-[11px] text-muted-foreground leading-relaxed">
                              <p className="font-medium text-foreground/80 mb-0.5">Proxy source</p>
                              <p>{def.proxy}{def.proxyYear ? ` (${def.proxyYear})` : ""}</p>
                              <Link href="/methodology" className="mt-1 inline-flex items-center gap-0.5 text-primary hover:underline text-[11px]">
                                Learn about our methodology →
                              </Link>
                            </div>
                          )}
                        </div>
                        {def && <p className="text-xs font-semibold tabular-nums shrink-0">{formatGBP(estimatedValue(def, l))}</p>}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {saveToPersonal && (
                <p className="mt-3 text-[11px] text-muted-foreground flex items-center gap-1.5">
                  <Check className="w-3 h-3 text-green-600 shrink-0" />
                  A separate copy will be saved to your personal history.
                </p>
              )}
            </div>
          </div>

          {hoursWarnings.length > 0 && (
            <div
              className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 mb-4 text-sm text-amber-900 flex items-start gap-2"
              data-testid="member-submit-hours-warning"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
              <div>
                <p className="font-semibold mb-1">Quick sanity check on your hours</p>
                <p className="text-xs mb-2">
                  These look unusual. You can still submit, but it's worth a glance to make sure they're right.
                </p>
                <ul className="text-xs space-y-0.5 list-disc pl-4">
                  {hoursWarnings.map(w => (
                    <li key={w.activityId} data-testid={`member-submit-hours-warning-${w.activityId}`}>
                      <span className="font-medium">{w.name}</span>{" "}
                      {w.reason === "high"
                        ? `(${w.hoursPerYear.toLocaleString("en-GB")} hrs seems very high. A full-time job is around 2,000 hrs/yr.)`
                        : "(0 hrs looks like it might have been left blank.)"}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          <div className="bg-white border border-border rounded-xl p-5 mb-4" data-testid="member-submit-manager-preview">
            <div className="flex items-center gap-2 mb-1">
              <Eye className="w-4 h-4 text-primary" />
              <h3 className="text-sm font-semibold text-foreground">How your manager will see this</h3>
            </div>
            <p className="text-xs text-muted-foreground mb-4">
              A preview of the rows that will appear in {orgName}'s activity dashboard.
            </p>

            <div className="rounded-lg border border-border bg-muted/10 p-4">
              <div className="flex items-center gap-2 mb-3 pb-3 border-b border-border">
                <div className="w-7 h-7 rounded-md bg-primary/10 flex items-center justify-center shrink-0">
                  <Building2 className="w-3.5 h-3.5 text-primary" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground truncate">{orgName} · Activity feed</p>
                  <p className="text-[10px] text-muted-foreground">
                    {`Activity on ${new Date(activityDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`}
                    {" · "}
                    {new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-muted-foreground border-b border-border">
                      <th className="font-semibold uppercase text-[10px] tracking-wider py-2 pr-3">Member</th>
                      <th className="font-semibold uppercase text-[10px] tracking-wider py-2 pr-3">Category</th>
                      <th className="font-semibold uppercase text-[10px] tracking-wider py-2 pr-3">Activity</th>
                      <th className="font-semibold uppercase text-[10px] tracking-wider py-2 pr-3 text-right">Hours</th>
                      <th className="font-semibold uppercase text-[10px] tracking-wider py-2 pr-3 text-right">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orderedSelected.map(l => {
                      const def = activitiesById.get(l.activityId);
                      const isSomethingElse = l.activityId === SOMETHING_ELSE_ID;
                      const displayName = isSomethingElse ? (l.title || "Something else") : (l.detail || def?.name || l.activityId);
                      const category = isSomethingElse ? "Custom" : (def?.category ?? "");
                      const previewTooltipOpen = openProxyTooltip === `preview-${l.activityId}`;
                      return (
                        <tr key={l.activityId} className="border-b border-border/60 align-top" data-testid={`member-submit-preview-row-${l.activityId}`}>
                          <td className="py-2 pr-3">
                            <p className="font-medium text-foreground">{user?.displayName || user?.email || "You"}</p>
                            {user?.displayName && user?.email && (
                              <p className="text-[10px] text-muted-foreground truncate">{user.email}</p>
                            )}
                          </td>
                          <td className="py-2 pr-3">
                            <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-semibold">{category}</span>
                          </td>
                          <td className="py-2 pr-3 max-w-md">
                            <p className="font-medium text-foreground">{displayName}</p>
                            <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">
                              {isSomethingElse
                                ? `${l.hoursPerYear} hrs`
                                : def?.unit === "hour"
                                  ? `${l.hoursPerYear} hrs`
                                  : `${l.quantity} ${def?.unitLabel}`}
                            </p>
                          </td>
                          <td className="py-2 pr-3 text-right whitespace-nowrap tabular-nums">{Math.round(l.hoursPerYear).toLocaleString("en-GB")}</td>
                          <td className="py-2 pr-3 text-right whitespace-nowrap">
                            {def ? (
                              <div className="flex items-center justify-end gap-1">
                                <span className="font-semibold text-foreground tabular-nums">{formatGBP(estimatedValue(def, l))}</span>
                                {!isSomethingElse && (
                                  <div className="relative">
                                    <button
                                      type="button"
                                      onClick={() => setOpenProxyTooltip(previewTooltipOpen ? null : `preview-${l.activityId}`)}
                                      className="text-muted-foreground/50 hover:text-muted-foreground transition-colors"
                                      aria-label="How this value is calculated"
                                    >
                                      <Info className="w-3 h-3" />
                                    </button>
                                    {previewTooltipOpen && (
                                      <div className="absolute right-0 top-5 z-20 w-56 px-2.5 py-2 rounded-md bg-white border border-border shadow-lg text-[11px] text-muted-foreground leading-relaxed">
                                        <p className="font-semibold text-foreground mb-1 tabular-nums">{calcBreakdown(def, l)}</p>
                                        {def.proxy && <p className="mb-1">{def.proxy}{def.proxyYear ? ` (${def.proxyYear})` : ""}</p>}
                                        <Link href="/methodology" className="text-primary hover:underline">
                                          Learn about our methodology →
                                        </Link>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-muted/40">
                      <td className="py-2 pr-3 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground" colSpan={3}>
                        Submission total
                      </td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap font-bold text-foreground tabular-nums" data-testid="member-submit-preview-total-hours">
                        {Math.round(totals.hours).toLocaleString("en-GB")}
                      </td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap font-bold text-foreground" data-testid="member-submit-preview-total-value">
                        {formatGBP(totals.value)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            <p className="text-[11px] text-muted-foreground mt-3">
              This is a preview. Your submission will be added to {orgName}'s totals and appear in their activity feed once you confirm below.
            </p>
          </div>

          {evidencePolicy !== "not_required" && (
            <div className="bg-white border border-border rounded-xl p-5 mb-4" data-testid="member-submit-evidence">
              <div className="flex items-center gap-2 mb-1">
                <Camera className="w-4 h-4 text-primary" />
                <h3 className="text-sm font-semibold text-foreground">
                  Evidence {evidencePolicy === "required" ? "(required)" : "(optional)"}
                </h3>
              </div>
              <p className="text-xs text-muted-foreground mb-3">
                {evidencePolicy === "required"
                  ? `${orgName} requires at least one photo (e.g. of the activity or a receipt) with every submission.`
                  : `Add a photo (e.g. of the activity or a receipt) to support your submission. It's optional for ${orgName}.`}
              </p>
              {evidence.length > 0 && (
                <ul className="space-y-1.5 mb-3">
                  {evidence.map(ev => (
                    <li key={ev.id} className="flex items-center gap-2 text-xs bg-muted/30 border border-border rounded-md px-2.5 py-1.5" data-testid={`member-submit-evidence-item-${ev.id}`}>
                      <Check className="w-3.5 h-3.5 text-green-600 shrink-0" />
                      <span className="flex-1 truncate text-foreground">{ev.name}</span>
                      <button
                        type="button"
                        onClick={() => setEvidence(prev => prev.filter(e => e.id !== ev.id))}
                        aria-label="Remove evidence"
                        className="text-muted-foreground hover:text-red-600"
                        data-testid={`member-submit-evidence-remove-${ev.id}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {evidence.length < 4 && (
                <label className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-semibold cursor-pointer transition-colors ${evidenceUploading ? "opacity-60 pointer-events-none" : ""} border-border hover:bg-muted/30 text-foreground`}>
                  {evidenceUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
                  {evidenceUploading ? "Uploading…" : evidence.length > 0 ? "Add another photo" : "Add a photo"}
                  <input
                    type="file"
                    accept={EVIDENCE_ACCEPT}
                    className="hidden"
                    disabled={evidenceUploading}
                    data-testid="member-submit-evidence-input"
                    onChange={e => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) uploadEvidence(f);
                    }}
                  />
                </label>
              )}
              {evidenceError && (
                <p className="text-xs text-red-600 mt-2" data-testid="member-submit-evidence-error">{evidenceError}</p>
              )}
              {evidencePolicy === "required" && evidence.length === 0 && (
                <p className="text-[11px] text-amber-700 mt-2" data-testid="member-submit-evidence-needed">
                  You'll need to add at least one photo before you can submit.
                </p>
              )}
            </div>
          )}

          {submitError && (
            <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 mb-4 text-sm text-red-700 flex items-start gap-2" data-testid="member-submit-error">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setStep("details")}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
              disabled={submitting}
            >
              <ArrowLeft className="w-4 h-4" /> Back
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={submitting || orderedSelected.length === 0 || (evidencePolicy === "required" && evidence.length === 0)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-white text-sm font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50"
              data-testid="member-submit-confirm"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
              {submitting ? "Submitting…" : `Submit to ${orgName}`}
            </button>
          </div>
        </motion.div>
      )}

      {step === "done" && (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="bg-white border border-border rounded-xl p-8 text-center" data-testid="member-submit-success">
          {withdrawn ? (
            <>
              <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mx-auto mb-4">
                <Undo2 className="w-6 h-6 text-amber-600" />
              </div>
              <h2 className="text-lg font-display font-semibold text-foreground mb-1">Submission withdrawn</h2>
              <p className="text-sm text-muted-foreground mb-6">
                Your submission to {orgName} has been removed and the org's totals have been re-balanced.
              </p>
            </>
          ) : (
            <>
              <div className={`w-12 h-12 rounded-full flex items-center justify-center mx-auto mb-4 ${submittedStatus === "pending" ? "bg-amber-100" : "bg-green-100"}`}>
                {submittedStatus === "pending" ? <Clock className="w-6 h-6 text-amber-600" /> : <Check className="w-6 h-6 text-green-600" />}
              </div>
              <h2 className="text-lg font-display font-semibold text-foreground mb-1">New organisation submission sent</h2>
              {submittedStatus === "pending" ? (
                <p className="text-sm text-muted-foreground mb-1" data-testid="member-submit-status-pending">
                  Your {orderedSelected.length} activit{orderedSelected.length === 1 ? "y" : "ies"} ({formatGBP(totals.value)} est. value) {createdRecordId ? `(record #${createdRecordId})` : ""} are awaiting organisation approval.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground mb-1" data-testid="member-submit-status-verified">
                  Your {orderedSelected.length} activit{orderedSelected.length === 1 ? "y" : "ies"} ({formatGBP(totals.value)} est. value) {createdRecordId ? `(record #${createdRecordId})` : ""} were automatically approved.
                </p>
              )}
              <p className="text-xs text-muted-foreground mb-4">
                {submittedStatus === "pending"
                  ? "They're now in the pending approvals queue."
                  : "Your organisation manager can see them flagged as member-submitted."}{" "}
                <Link
                  href="/org/submit/history"
                  className="text-primary underline font-medium"
                  data-testid="member-submit-history-link"
                >
                  View all your submissions
                </Link>
              </p>
              {saveToPersonal && !withdrawn && (
                <div className="flex items-center justify-center gap-1.5 text-xs text-green-700 bg-green-50 border border-green-200 rounded-lg px-3 py-2 mb-4" data-testid="member-submit-personal-confirmation">
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    A separate copy has been saved to your personal history.{" "}
                    <a
                      href="/history"
                      className="underline font-medium hover:text-green-800"
                      data-testid="member-submit-personal-link"
                    >
                      View your history
                    </a>
                  </span>
                </div>
              )}
              {createdRecordId && (
                <div className="mb-6">
                  <button
                    type="button"
                    onClick={withdrawSubmission}
                    disabled={withdrawing}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-700 disabled:opacity-60"
                    data-testid="member-submit-withdraw"
                  >
                    {withdrawing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Undo2 className="w-3.5 h-3.5" />}
                    {withdrawing ? "Withdrawing…" : "Sent by mistake? Withdraw this submission"}
                  </button>
                  {withdrawError && (
                    <p className="text-xs text-red-600 mt-2" data-testid="member-submit-withdraw-error">{withdrawError}</p>
                  )}
                </div>
              )}
            </>
          )}
          <div className="flex items-center justify-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => {
                setLines({});
                setActivityDate(todayIso());
                setSaveToPersonal(false);
                setEvidence([]);
                setEvidenceError(null);
                setCreatedRecordId(null);
                setSubmittedStatus(null);
                setWithdrawn(false);
                setWithdrawError(null);
                setStep("select");
              }}
              className="px-4 py-2 rounded-lg border border-border text-sm font-medium hover:bg-muted/30 transition-colors"
            >
              {withdrawn ? "Start a new submission" : "Submit more"}
            </button>
            <button
              type="button"
              onClick={() => setLocation("/org")}
              className="px-4 py-2 rounded-lg bg-primary text-white text-sm font-semibold hover:bg-primary/90 transition-colors"
            >
              Back to organisation
            </button>
          </div>
        </motion.div>
      )}
      <EvidenceLightbox item={lightbox} onClose={() => setLightbox(null)} />
    </div>
    </>
  );
}
