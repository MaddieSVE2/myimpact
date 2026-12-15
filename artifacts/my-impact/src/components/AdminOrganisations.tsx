import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { Eye } from "lucide-react";
import { BASE, apiJson } from "@/lib/api";
import { startOrgView } from "@/lib/view-as-org";


const SECTION_LABELS: Record<string, string> = {
  locationMap: "Location map",
  categories: "Category breakdown",
  sroi: "SROI",
  valuePerMember: "Value per member",
  topActivities: "Top activities",
  pulseSummary: "Pulse summary",
  skills: "Skills",
};
const SECTION_KEYS = Object.keys(SECTION_LABELS);
// Skills is opt-in (default off); all other sections default to visible.
const SECTION_DEFAULTS: Record<string, boolean> = Object.fromEntries(
  SECTION_KEYS.map(k => [k, k !== "skills"]),
);

interface AdminOrg {
  id: string;
  name: string;
  type: string;
  dataSharingMode: "explicit_submission" | "consented_logging";
  contactName: string | null;
  contactEmail: string | null;
  inviteCode: string;
  dashboardSections: Record<string, boolean>;
  fullTierEnabled: boolean;
  revokedAt: string | null;
  createdAt: string;
  memberCount: number;
  totalMembershipCount: number;
  managerCount: number;
  hasManager: boolean;
}

function ModeBadge({ mode }: { mode: AdminOrg["dataSharingMode"] }) {
  const consented = mode === "consented_logging";
  return (
    <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold border ${consented ? "bg-blue-100 text-blue-800 border-blue-200" : "bg-secondary text-muted-foreground border-border"}`}>
      {consented ? "Consented logging" : "Explicit submission"}
    </span>
  );
}

interface AdminOrgMember {
  userId: string;
  name: string;
  email: string;
  role: string;
  status: string;
  joinedAt: string;
}

/**
 * Superadmin member list for an organisation, with per-member removal. Lets
 * an admin unblock a user stuck in an org (e.g. a sole manager who cannot
 * demote or leave otherwise).
 */
function OrgMembersPanel({ org, onOrgUpdated }: { org: AdminOrg; onOrgUpdated: (org: AdminOrg) => void }) {
  const [open, setOpen] = useState(false);
  const [members, setMembers] = useState<AdminOrgMember[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadMembers() {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${org.id}/members`, { credentials: "include" });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to load members");
      setMembers(data.members);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load members");
    } finally {
      setLoading(false);
    }
  }

  function toggleOpen() {
    const next = !open;
    setOpen(next);
    if (next && members === null) loadMembers();
  }

  async function removeMember(m: AdminOrgMember) {
    const confirmed = window.confirm(
      `Remove ${m.name} (${m.email || "no email"}) from "${org.name}"?\n\nTheir membership is deleted immediately; their personal activity history is kept. They can rejoin another organisation via the normal invite flow.`
    );
    if (!confirmed) return;
    setBusyId(m.userId);
    setError(null);
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${org.id}/members/${m.userId}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to remove member");
      setMembers(prev => (prev ?? []).filter(x => x.userId !== m.userId));
      if (data.org) onOrgUpdated(data.org);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to remove member");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mb-4">
      <button
        type="button"
        onClick={toggleOpen}
        className="px-3 py-1.5 rounded-lg bg-secondary hover:bg-secondary/70 text-foreground text-xs font-semibold transition-colors border border-border"
        data-testid={`button-view-members-${org.id}`}
      >
        {open ? "Hide members" : `View members (${org.totalMembershipCount})`}
      </button>
      {open && (
        <div className="mt-3 border border-border rounded-lg overflow-hidden" data-testid={`panel-members-${org.id}`}>
          {loading ? (
            <p className="text-xs text-muted-foreground p-3">Loading members…</p>
          ) : (members ?? []).length === 0 ? (
            <p className="text-xs text-muted-foreground p-3">No members.</p>
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-secondary/50 text-left text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium">Email</th>
                  <th className="px-3 py-2 font-medium">Role</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {(members ?? []).map(m => (
                  <tr key={m.userId} className="border-t border-border" data-testid={`row-admin-member-${m.userId}`}>
                    <td className="px-3 py-2 text-foreground font-medium">{m.name}</td>
                    <td className="px-3 py-2 text-muted-foreground">{m.email || "—"}</td>
                    <td className="px-3 py-2">
                      <span className={`px-1.5 py-0.5 rounded font-semibold ${m.role === "manager" ? "bg-primary/10 text-primary" : "bg-secondary text-muted-foreground"}`}>{m.role}</span>
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{m.status}</td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        disabled={busyId === m.userId}
                        onClick={() => removeMember(m)}
                        className="text-destructive hover:underline font-semibold disabled:opacity-50"
                        data-testid={`button-remove-member-${m.userId}`}
                      >
                        {busyId === m.userId ? "Removing…" : "Remove"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {error && <p className="text-xs text-destructive p-3 border-t border-border">{error}</p>}
        </div>
      )}
    </div>
  );
}

interface AdminOrgChallenge {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
}

function OrgChallengesAdminPanel({ org }: { org: AdminOrg }) {
  const [open, setOpen] = useState(false);
  const [challenges, setChallenges] = useState<AdminOrgChallenge[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadChallenges() {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${org.id}/challenges`, { credentials: "include" });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to load challenges");
      setChallenges(data.challenges);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load challenges");
    } finally {
      setLoading(false);
    }
  }

  async function removeChallenge(challenge: AdminOrgChallenge) {
    if (!window.confirm(
      `Permanently delete "${challenge.name}" from ${org.name}?\n\nThis removes the challenge and its participant progress for everyone, including students. It cannot be undone. Personal activity records are not deleted.`
    )) return;
    setBusyId(challenge.id);
    setError(null);
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${org.id}/challenges/${challenge.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to delete challenge");
      setChallenges(previous => previous.filter(c => c.id !== challenge.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete challenge");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mb-4">
      <button type="button" onClick={() => { setOpen(!open); if (!open) void loadChallenges(); }}
        className="px-3 py-1.5 rounded-lg bg-secondary hover:bg-secondary/70 text-foreground text-xs font-semibold border border-border"
        data-testid={`button-view-challenges-${org.id}`}>
        {open ? "Hide challenges" : "Manage challenges"}
      </button>
      {open && (
        <div className="mt-3 rounded-lg border border-border p-3" data-testid={`panel-challenges-${org.id}`}>
          {loading ? <p className="text-xs text-muted-foreground">Loading challenges…</p> :
            challenges.length === 0 ? <p className="text-xs text-muted-foreground">No challenges for this organisation.</p> :
              <ul className="space-y-2">
                {challenges.map(challenge => (
                  <li key={challenge.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 text-sm">
                    <div>
                      <span className="font-medium text-foreground">{challenge.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {new Date(challenge.endDate).getTime() < Date.now() ? "Ended" : "Active"} · Ends {new Date(challenge.endDate).toLocaleDateString("en-GB")}
                      </span>
                    </div>
                    <button type="button" onClick={() => void removeChallenge(challenge)}
                      disabled={busyId !== null}
                      className="text-xs font-semibold text-destructive hover:underline disabled:opacity-50"
                      data-testid={`button-delete-challenge-${challenge.id}`}>
                      {busyId === challenge.id ? "Deleting…" : "Delete challenge"}
                    </button>
                  </li>
                ))}
              </ul>}
          {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
        </div>
      )}
    </div>
  );
}

export default function AdminOrganisations() {
  const [orgs, setOrgs] = useState<AdminOrg[]>([]);
  const [fetching, setFetching] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  // Only a super user is offered "View as organisation"; the server decides.
  const [canView, setCanView] = useState(false);

  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    name: "",
    type: "charity",
    contactName: "",
    contactEmail: "",
    dataSharingMode: "explicit_submission" as AdminOrg["dataSharingMode"],
  });
  const [formSections, setFormSections] = useState<Record<string, boolean>>(
    () => ({ ...SECTION_DEFAULTS }),
  );
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${BASE}/api/admin/orgs`, { credentials: "include" })
      .then(r => r.json())
      .then(data => {
        if (data.error) throw new Error(data.error);
        setOrgs(data.orgs);
      })
      .catch(err => setError(err.message ?? "Failed to load organisations"))
      .finally(() => setFetching(false));
  }, []);

  useEffect(() => {
    apiJson<{ allowed: boolean }>("/api/admin/view-org").then(d => setCanView(d.allowed)).catch(() => setCanView(false));
  }, []);

  async function viewOrg(org: AdminOrg) {
    setBusy(org.id + "-view");
    try {
      await startOrgView(org.id);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Could not open this organisation");
      setBusy(null);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreateError(null);
    setBusy("create");
    try {
      const r = await fetch(`${BASE}/api/admin/orgs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ ...form, dashboardSections: formSections }),
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to create organisation");
      setOrgs(prev => [data.org, ...prev]);
      setShowCreate(false);
      setForm({ name: "", type: "charity", contactName: "", contactEmail: "", dataSharingMode: "explicit_submission" });
      setFormSections({ ...SECTION_DEFAULTS });
    } catch (err: unknown) {
      setCreateError(err instanceof Error ? err.message : "Failed to create organisation");
    } finally {
      setBusy(null);
    }
  }

  async function toggleSection(org: AdminOrg, key: string) {
    const next = { ...org.dashboardSections, [key]: !org.dashboardSections[key] };
    setBusy(org.id + "-sections");
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${org.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ dashboardSections: next }),
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to update sections");
      setOrgs(prev => prev.map(o => (o.id === org.id ? data.org : o)));
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to update sections");
    } finally {
      setBusy(null);
    }
  }

  async function toggleFullTier(org: AdminOrg) {
    setBusy(org.id + "-fulltier");
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${org.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ fullTierEnabled: !org.fullTierEnabled }),
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to update tier");
      setOrgs(prev => prev.map(o => (o.id === org.id ? data.org : o)));
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to update tier");
    } finally {
      setBusy(null);
    }
  }

  async function renameOrg(org: AdminOrg) {
    const name = newName.trim();
    if (!name || name.length > 200) {
      alert("Enter an organisation name between 1 and 200 characters.");
      return;
    }
    setBusy(org.id + "-rename");
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${org.id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to rename organisation");
      setOrgs(previous => previous.map(o => o.id === org.id ? data.org : o));
      setRenamingId(null);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to rename organisation");
    } finally {
      setBusy(null);
    }
  }

  const [importPreview, setImportPreview] = useState<{
    orgId: string;
    file: unknown;
    preview: {
      sourceOrg: { id: string; name: string; type: string; dataSharingMode: string; exportedAt: string };
      willCreate: { migratedActivities: number; settingsApplied: string[]; surveyAggregatesPreserved: number };
      membersInSource: number;
      membersNote: string;
    };
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importTargetRef = useRef<string | null>(null);

  function downloadBlob(content: string, filename: string, type: string) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  }

  async function handleExport(org: AdminOrg) {
    setBusy(org.id + "-export");
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${org.id}/export`, { credentials: "include" });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to export organisation data");
      const slug = org.name.replace(/\s+/g, "-").toLowerCase();
      downloadBlob(JSON.stringify(data, null, 2), `my-impact-export-${slug}.json`, "application/json");
      if (typeof data.humanReadableSummary === "string") {
        downloadBlob(data.humanReadableSummary, `my-impact-export-${slug}-summary.txt`, "text/plain;charset=utf-8");
      }
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to export organisation data");
    } finally {
      setBusy(null);
    }
  }

  function startImport(org: AdminOrg) {
    importTargetRef.current = org.id;
    fileInputRef.current?.click();
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    const orgId = importTargetRef.current;
    if (!file || !orgId) return;
    setBusy(orgId + "-import");
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error("That file isn't valid JSON. Choose a My Impact organisation export file.");
      }
      const r = await fetch(`${BASE}/api/admin/orgs/${orgId}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ dryRun: true, export: parsed }),
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Import validation failed");
      setImportPreview({ orgId, file: parsed, preview: data.preview });
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Import validation failed");
    } finally {
      setBusy(null);
    }
  }

  async function confirmImport() {
    if (!importPreview) return;
    const { orgId, file } = importPreview;
    setBusy(orgId + "-import-commit");
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${orgId}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ dryRun: false, export: file }),
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Import failed");
      setImportPreview(null);
      alert(`Import complete: ${data.imported.migratedActivities} activity record(s) restored and marked as migrated, and ${data.imported.settingsApplied.length} setting(s) applied. Members re-join through the normal join flow.`);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(null);
    }
  }

  async function handleResendActivation(org: AdminOrg) {
    setBusy(org.id + "-resend");
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${org.id}/resend-activation`, {
        method: "POST",
        credentials: "include",
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to re-send the activation email");
      alert(`Activation email re-sent to ${data.sentTo}.`);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to re-send the activation email");
    } finally {
      setBusy(null);
    }
  }

  async function handleRevoke(org: AdminOrg) {
    const confirmed = window.confirm(
      `Revoke access for "${org.name}"?\n\nManagers will immediately lose access to the organisation dashboard and API. The organisation's data is retained for 180 days, and the contact (${org.contactEmail ?? "no email on file"}) will be notified by email.`
    );
    if (!confirmed) return;
    setBusy(org.id + "-revoke");
    try {
      const r = await fetch(`${BASE}/api/admin/orgs/${org.id}/revoke`, {
        method: "POST",
        credentials: "include",
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error ?? "Failed to revoke organisation");
      if (data.org) setOrgs(prev => prev.map(o => (o.id === org.id ? data.org : o)));
      if (data.warning) alert(data.warning);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to revoke organisation");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div data-testid="admin-organisations">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={handleImportFile}
        data-testid="input-import-file"
      />
      {importPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-xl bg-background border border-border shadow-xl p-6" data-testid="import-preview-dialog">
            <h3 className="text-lg font-display font-bold text-foreground mb-1">Confirm import</h3>
            <p className="text-sm text-muted-foreground mb-4">
              Import data from <strong className="text-foreground">{importPreview.preview.sourceOrg.name}</strong> (exported {new Date(importPreview.preview.sourceOrg.exportedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}) into this fresh organisation. Nothing has been imported yet.
            </p>
            <ul className="text-sm text-foreground space-y-1.5 mb-4">
              <li>• <strong>{importPreview.preview.willCreate.migratedActivities}</strong> historical activity record(s) will be restored, marked as migrated.</li>
              <li>• <strong>{importPreview.preview.willCreate.settingsApplied.length}</strong> organisation setting(s) will be applied (branding, SROI assumptions, reporting year, toggles).</li>
              <li>• Survey aggregates from <strong>{importPreview.preview.willCreate.surveyAggregatesPreserved}</strong> survey(s) will be preserved for reference.</li>
              <li>• <strong>{importPreview.preview.membersInSource}</strong> member(s) existed in the source organisation. {importPreview.preview.membersNote}</li>
            </ul>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportPreview(null)}
                className="px-4 py-2 rounded-lg text-sm font-medium border border-border text-foreground hover:bg-secondary transition-colors"
                data-testid="button-import-cancel"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmImport}
                disabled={busy === importPreview.orgId + "-import-commit"}
                className="px-4 py-2 rounded-lg bg-primary text-white text-sm font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50"
                data-testid="button-import-confirm"
              >
                {busy === importPreview.orgId + "-import-commit" ? "Importing…" : "Import data"}
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between mt-12 mb-2">
        <h2 className="text-xl font-display font-bold text-foreground">Organisations</h2>
        <button
          onClick={() => setShowCreate(v => !v)}
          className="px-4 py-1.5 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90 transition-colors"
          data-testid="button-new-org"
        >
          {showCreate ? "Cancel" : "New organisation"}
        </button>
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        Manage live organisations: create with a data-sharing type, rename, manage challenges, control dashboard sections and revoke access.{" "}
        <Link href="/org/types/explicit-submission" className="text-primary hover:underline">Explicit submission</Link>{" · "}
        <Link href="/org/types/consented-logging" className="text-primary hover:underline">Consented logging</Link>
      </p>

      {showCreate && (
        <form onSubmit={handleCreate} className="rounded-xl border border-border bg-background p-5 mb-6 grid grid-cols-1 sm:grid-cols-2 gap-4" data-testid="form-create-org">
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Organisation name</label>
            <input required value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:border-primary" data-testid="input-org-name" />
          </div>
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Type</label>
            <select value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg border border-border text-sm bg-white" data-testid="select-org-type">
              <option value="charity">Charity</option>
              <option value="company">Company</option>
              <option value="university">University</option>
              <option value="school">School</option>
              <option value="community">Community group</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Contact name</label>
            <input required value={form.contactName} onChange={e => setForm(f => ({ ...f, contactName: e.target.value }))}
              className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:border-primary" data-testid="input-contact-name" />
          </div>
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Contact email</label>
            <input required type="email" value={form.contactEmail} onChange={e => setForm(f => ({ ...f, contactEmail: e.target.value }))}
              className="bg-white w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:border-primary" data-testid="input-contact-email" />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-foreground mb-1.5">
              Data-sharing type <span className="text-muted-foreground font-normal">(cannot be changed after creation — <Link href="/org/types/explicit-submission" className="text-primary hover:underline">learn more</Link>)</span>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {([
                { value: "explicit_submission", title: "Explicit submission", desc: "Members choose which activities to submit to the organisation. Default and most private." },
                { value: "consented_logging", title: "Consented logging", desc: "Activities are shared automatically for members who consent at join time. Never journals or pulse answers." },
              ] as const).map(opt => (
                <label key={opt.value} className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer text-sm transition-colors ${form.dataSharingMode === opt.value ? "border-primary bg-primary/5" : "border-border hover:border-primary/40"}`}>
                  <input type="radio" name="dataSharingMode" className="mt-0.5" checked={form.dataSharingMode === opt.value}
                    onChange={() => setForm(f => ({ ...f, dataSharingMode: opt.value }))} data-testid={`radio-mode-${opt.value}`} />
                  <span>
                    <span className="font-semibold text-foreground block">{opt.title}</span>
                    <span className="text-xs text-muted-foreground">{opt.desc}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-foreground mb-1.5">Dashboard sections</label>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {SECTION_KEYS.map(key => (
                <label key={key} className="flex items-center gap-1.5 text-sm text-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formSections[key] !== false}
                    onChange={() => setFormSections(s => ({ ...s, [key]: !(s[key] !== false) }))}
                    data-testid={`checkbox-create-section-${key}`}
                  />
                  {SECTION_LABELS[key]}
                </label>
              ))}
            </div>
          </div>
          {createError && <p className="text-xs text-red-600 sm:col-span-2">{createError}</p>}
          <div className="sm:col-span-2">
            <button type="submit" disabled={busy === "create"}
              className="px-5 py-2 rounded-lg bg-primary text-white text-sm font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50" data-testid="button-create-org">
              {busy === "create" ? "Creating…" : "Create organisation"}
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="rounded-md bg-destructive/10 border border-destructive/20 text-destructive px-4 py-3 text-sm mb-6">{error}</div>
      )}
      {fetching && !error && <p className="text-sm text-muted-foreground">Loading organisations…</p>}
      {!fetching && !error && orgs.length === 0 && (
        <p className="text-sm text-muted-foreground italic">No organisations yet.</p>
      )}

      {!fetching && !error && orgs.length > 0 && (
        <div className="flex flex-col gap-3">
          {orgs.map(org => (
            <div key={org.id} className={`rounded-xl border shadow-sm overflow-hidden ${org.revokedAt ? "border-destructive/30 bg-destructive/5" : "border-border bg-background"}`} data-testid={`admin-org-${org.id}`}>
              <div className="flex items-center">
              <button
                type="button"
                onClick={() => setExpandedId(id => (id === org.id ? null : org.id))}
                className="min-w-0 flex-1 flex items-center justify-between gap-4 px-5 py-4 text-left"
              >
                <div className="min-w-0">
                  <span className="font-semibold text-foreground truncate block">{org.name}</span>
                  <span className="text-xs text-muted-foreground capitalize">{org.type} · {org.memberCount} member{org.memberCount !== 1 ? "s" : ""}</span>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {!org.revokedAt && !org.hasManager && (
                    <span className="inline-block px-2 py-0.5 rounded-full text-xs font-semibold border bg-amber-100 text-amber-800 border-amber-200" data-testid={`badge-no-manager-${org.id}`}>No manager yet</span>
                  )}
                  {org.revokedAt && (
                    <span className="inline-block px-2 py-0.5 rounded-full text-xs font-semibold border bg-red-100 text-red-700 border-red-200">Revoked</span>
                  )}
                  <ModeBadge mode={org.dataSharingMode} />
                </div>
              </button>
              {canView && !org.revokedAt && (
                <button
                  type="button"
                  onClick={() => void viewOrg(org)}
                  disabled={busy === org.id + "-view"}
                  aria-label={`View ${org.name} as its managers see it`}
                  className="mr-5 inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-white px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-secondary transition-colors disabled:opacity-50"
                  data-testid={`button-view-org-${org.id}`}
                >
                  <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  {busy === org.id + "-view" ? "Opening…" : "View"}
                </button>
              )}
              </div>
              {expandedId === org.id && (
                <div className="px-5 pb-4 border-t border-border pt-4">
                  <div className="mb-4">
                    <span className="text-muted-foreground text-xs font-medium uppercase tracking-wide">Organisation name</span>
                    {renamingId === org.id ? (
                      <form onSubmit={e => { e.preventDefault(); void renameOrg(org); }} className="mt-2 flex flex-wrap gap-2">
                        <input autoFocus aria-label="Organisation name" maxLength={200} required value={newName}
                          onChange={e => setNewName(e.target.value)}
                          className="min-w-0 flex-1 rounded-lg border border-border bg-white px-3 py-1.5 text-sm"
                          data-testid={`input-rename-org-${org.id}`} />
                        <button type="submit" disabled={busy === org.id + "-rename"}
                          className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
                          {busy === org.id + "-rename" ? "Saving…" : "Save name"}
                        </button>
                        <button type="button" onClick={() => setRenamingId(null)} className="text-xs text-muted-foreground">Cancel</button>
                      </form>
                    ) : (
                      <div className="mt-1 flex items-center gap-3">
                        <span className="text-sm text-foreground">{org.name}</span>
                        {!org.revokedAt && <button type="button" onClick={() => { setNewName(org.name); setRenamingId(org.id); }}
                          className="text-xs font-semibold text-primary hover:underline"
                          data-testid={`button-rename-org-${org.id}`}>Rename</button>}
                      </div>
                    )}
                    <p className="mt-1 text-xs text-muted-foreground">Renaming keeps the existing members, invite code and organisation history.</p>
                  </div>
                  <div className="grid grid-cols-2 gap-x-8 gap-y-2 text-sm mb-4">
                    <div>
                      <span className="text-muted-foreground text-xs font-medium uppercase tracking-wide">Contact</span>
                      <p className="text-foreground mt-0.5">{org.contactName ?? <span className="italic text-muted-foreground">Not set</span>}</p>
                    </div>
                    <div>
                      <span className="text-muted-foreground text-xs font-medium uppercase tracking-wide">Email</span>
                      <p className="text-foreground mt-0.5">{org.contactEmail ?? <span className="italic text-muted-foreground">Not set</span>}</p>
                    </div>
                    <div>
                      <span className="text-muted-foreground text-xs font-medium uppercase tracking-wide">Invite code</span>
                      <p className="text-primary font-bold tracking-widest mt-0.5">{org.inviteCode}</p>
                    </div>
                    <div>
                      <span className="text-muted-foreground text-xs font-medium uppercase tracking-wide">Created</span>
                      <p className="text-foreground mt-0.5">{new Date(org.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</p>
                    </div>
                    {org.revokedAt && (
                      <div className="col-span-2">
                        <span className="text-muted-foreground text-xs font-medium uppercase tracking-wide">Revoked</span>
                        <p className="text-destructive mt-0.5">
                          {new Date(org.revokedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} — data retained until{" "}
                          {new Date(new Date(org.revokedAt).getTime() + 180 * 24 * 60 * 60 * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="mb-4">
                    <span className="text-muted-foreground text-xs font-medium uppercase tracking-wide">Organisation tier</span>
                    <div className="flex items-center gap-3 mt-2">
                      <button
                        type="button"
                        disabled={busy === org.id + "-fulltier" || !!org.revokedAt}
                        onClick={() => toggleFullTier(org)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors disabled:opacity-50 ${org.fullTierEnabled ? "bg-green-100 text-green-800 border-green-200" : "bg-secondary text-muted-foreground border-border"}`}
                        data-testid={`toggle-full-tier-${org.id}`}
                      >
                        {busy === org.id + "-fulltier" ? "Saving…" : org.fullTierEnabled ? "Full tier: ON" : "Full tier: OFF"}
                      </button>
                      <p className="text-xs text-muted-foreground">
                        {org.fullTierEnabled
                          ? "Managers see the full Organisation-tier dashboard (analytics, challenges, pulse, export, settings)."
                          : "Managers see the lite portal with the upgrade prompt."}
                      </p>
                    </div>
                  </div>

                  <OrgMembersPanel
                    org={org}
                    onOrgUpdated={updated => setOrgs(prev => prev.map(o => (o.id === updated.id ? updated : o)))}
                  />
                  <OrgChallengesAdminPanel org={org} />

                  <span className="text-muted-foreground text-xs font-medium uppercase tracking-wide">Dashboard sections</span>
                  <div className="flex flex-wrap gap-2 mt-2 mb-4">
                    {SECTION_KEYS.map(key => {
                      const on = org.dashboardSections[key] !== false;
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={busy === org.id + "-sections" || !!org.revokedAt}
                          onClick={() => toggleSection(org, key)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors disabled:opacity-50 ${on ? "bg-green-100 text-green-800 border-green-200" : "bg-secondary text-muted-foreground border-border line-through"}`}
                          data-testid={`toggle-section-${key}`}
                        >
                          {SECTION_LABELS[key]}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleExport(org)}
                      disabled={busy === org.id + "-export"}
                      className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-colors border disabled:opacity-50 ${org.revokedAt ? "bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200" : "bg-secondary hover:bg-secondary/70 text-foreground border-border"}`}
                      data-testid={`button-export-${org.id}`}
                    >
                      {busy === org.id + "-export" ? "Exporting…" : org.revokedAt ? "Export data (data request)" : "Export data"}
                    </button>
                    {!org.revokedAt && org.totalMembershipCount === 0 && (
                      <button
                        type="button"
                        onClick={() => startImport(org)}
                        disabled={busy === org.id + "-import"}
                        className="px-4 py-1.5 rounded-lg bg-secondary hover:bg-secondary/70 text-foreground text-sm font-medium transition-colors border border-border disabled:opacity-50"
                        data-testid={`button-import-${org.id}`}
                      >
                        {busy === org.id + "-import" ? "Validating…" : "Import data…"}
                      </button>
                    )}
                    {!org.revokedAt && !org.hasManager && (
                      <button
                        type="button"
                        onClick={() => handleResendActivation(org)}
                        disabled={busy === org.id + "-resend" || !org.contactEmail}
                        className="px-4 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 text-sm font-medium transition-colors border border-amber-200 disabled:opacity-50"
                        data-testid={`button-resend-activation-${org.id}`}
                      >
                        {busy === org.id + "-resend" ? "Sending…" : "Re-send activation email"}
                      </button>
                    )}
                    {!org.revokedAt && (
                      <button
                        type="button"
                        onClick={() => handleRevoke(org)}
                        disabled={busy === org.id + "-revoke"}
                        className="px-4 py-1.5 rounded-lg bg-destructive/10 hover:bg-destructive/20 text-destructive text-sm font-medium transition-colors border border-destructive/20 disabled:opacity-50"
                        data-testid={`button-revoke-${org.id}`}
                      >
                        {busy === org.id + "-revoke" ? "Revoking…" : "Revoke access"}
                      </button>
                    )}
                  </div>
                  {org.revokedAt && (
                    <p className="text-xs text-muted-foreground mt-2">Export remains available during the 180-day retention window for data requests.</p>
                  )}
                  {!org.revokedAt && !org.hasManager && (
                    <p className="text-xs text-muted-foreground mt-2">
                      {org.contactEmail
                        ? `No one has claimed the manager seat yet. Re-sending emails the invite code to ${org.contactEmail}.`
                        : "No one has claimed the manager seat yet, and no contact email is on file — add one via the contact details to re-send the activation email."}
                    </p>
                  )}
                  {!org.revokedAt && org.totalMembershipCount === 0 && (
                    <p className="text-xs text-muted-foreground mt-2">Import restores an exported organisation's settings and historical activity data into this fresh organisation, marked as migrated. Members re-join through the normal join flow.</p>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
