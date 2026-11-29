import { pgTable, text, timestamp, unique, numeric, boolean, integer, jsonb, index, serial } from "drizzle-orm/pg-core";
import { usersTable } from "./auth";
import { impactRecordsTable } from "./impact";

export const organisationsTable = pgTable("organisations", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  type: text("type").notNull(),
  inviteCode: text("invite_code").notNull().unique(),
  // Org-level toggle controlling whether members of this org see / can use
  // the in-app AI Sidekick. Managed from /org/settings → AI features.
  aiSidekickEnabled: boolean("ai_sidekick_enabled").notNull().default(true),
  // Org-level toggle controlling whether members of this org see the
  // leaderboard on all challenges. Managed from /org/settings → AI features.
  challengeLeaderboardEnabled: boolean("challenge_leaderboard_enabled").notNull().default(true),
  // Org branding — all optional. logoKey is an object-storage key (relative to
  // PRIVATE_OBJECT_DIR) for an uploaded logo image. brandPrimary / brandAccent
  // are 6-digit hex strings (e.g. "#0EA5E9"). Unset = use default My Impact
  // styling. Managed from /org/settings → Org profile → Branding.
  logoKey: text("logo_key"),
  brandPrimary: text("brand_primary"),
  brandAccent: text("brand_accent"),
  // Per-org SROI cost-per-volunteer (whole pounds) used in the dashboard SROI
  // explainer. NULL means "use the application default" (£475). Managed from
  // /org/settings → Org profile → SROI assumptions.
  // When the manager enters sub-amounts (recruitment / onboarding / support /
  // admin), this field is the derived total (sum of non-null sub-amounts) so
  // the dashboard always reads a single number.
  sroiCostPerVolunteer: integer("sroi_cost_per_volunteer"),
  // Optional per-line-item breakdown of the per-volunteer cost. Power-user
  // managers (e.g. larger charities) split the total so it's auditable and
  // they can justify it to funders. Each is in whole pounds and may be NULL
  // independently. When all four are NULL there is no breakdown and the
  // single sroiCostPerVolunteer figure (or default) is used as-is.
  sroiCostRecruitment: integer("sroi_cost_recruitment"),
  sroiCostOnboarding: integer("sroi_cost_onboarding"),
  sroiCostSupport: integer("sroi_cost_support"),
  sroiCostAdmin: integer("sroi_cost_admin"),
  // Per-org summary period start stored as "MM-DD" (e.g. "09-01" for Sep 1).
  // Determines the start of each annual reporting window. Defaults to "01-01"
  // (calendar year). Admins can choose: calendar (01-01), academic (09-01),
  // financial (04-01), or any custom month-day.
  summaryYearStart: text("summary_year_start").notNull().default("01-01"),
  allowedDomain: text("allowed_domain"),
  // When true, every activity a member logs is automatically approved into
  // the org's verified totals (an approved record_verifications row is
  // created at save time) — no manager verification queue step needed.
  // Journal entries live in a separate table and are never shared.
  autoVerifyActivities: boolean("auto_verify_activities").notNull().default(false),
  // When true, people who join with the org's invite code or link become
  // active members straight away, with no manager approval step.
  autoApproveMembers: boolean("auto_approve_members").notNull().default(false),
  // Evidence policy for member activity submissions to this org:
  //   'required'     — a submission must include at least one evidence photo.
  //   'optional'     — evidence can be attached but isn't mandatory (default).
  //   'not_required' — the submission UI doesn't prompt for evidence at all.
  // Managed from /org/settings → Approvals. Changing it never affects
  // already-submitted activities.
  evidencePolicy: text("evidence_policy").notNull().default("optional"),
  // Data-sharing model, fixed at creation and never editable afterwards:
  //   'explicit_submission' — members choose which activities to submit to the org (default / legacy behaviour).
  //   'consented_logging'   — all activities (never journals or pulse/wellbeing answers) are shared automatically
  //                           for members who gave consent at join time.
  dataSharingMode: text("data_sharing_mode").notNull().default("explicit_submission"),
  // Org contact (set by super-admin at creation; also backfilled from org_registrations).
  contactName: text("contact_name"),
  contactEmail: text("contact_email"),
  // Set when a super-admin revokes the organisation. Revoked orgs lose all
  // dashboard/API access immediately; data is retained for 180 days from this
  // timestamp before becoming eligible for deletion.
  revokedAt: timestamp("revoked_at"),
  // Per-org dashboard section visibility, managed by the super-admin. NULL =
  // defaults (all legacy sections visible; `skills` hidden). Shape:
  // { locationMap, categories, sroi, valuePerMember, topActivities,
  // pulseSummary, skills } — each boolean.
  dashboardSections: jsonb("dashboard_sections"),
  // Super-admin toggle: when true, managers of this org get the full
  // Organisation-tier dashboard (/org/dashboard and its sub-pages) instead of
  // the lite portal view with the upsell card. Managed from the admin panel.
  fullTierEnabled: boolean("full_tier_enabled").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// One row per member of a consented-logging org recording their data-sharing
// consent. `shareFrom` is the earliest entry date shared (their chosen
// historic date, or their join moment when they opted to share from join
// onwards). Withdrawing sets status='withdrawn' + withdrawnAt and immediately
// removes the member's activities from org aggregates.
export const orgMemberConsentsTable = pgTable("org_member_consents", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => usersTable.id),
  status: text("status").notNull().default("active"), // 'active' | 'withdrawn'
  shareFrom: timestamp("share_from").notNull(),
  // 'historic' (member picked a past date) | 'from_join'
  shareScope: text("share_scope").notNull(),
  grantedAt: timestamp("granted_at").defaultNow().notNull(),
  withdrawnAt: timestamp("withdrawn_at"),
}, (t) => ({
  memberUnique: unique("org_member_consents_member_unique").on(t.orgId, t.userId),
  orgIdx: index("org_member_consents_org_idx").on(t.orgId),
}));

export const orgMembersTable = pgTable("org_members", {
  orgId: text("org_id").notNull().references(() => organisationsTable.id),
  userId: text("user_id").notNull().references(() => usersTable.id),
  role: text("role").notNull().default("member"),
  status: text("status").notNull().default("pending"),
  joinedAt: timestamp("joined_at").defaultNow().notNull(),
}, (table) => ({
  membershipUnique: unique("org_members_membership_unique").on(table.orgId, table.userId),
  userStatusIdx: index("org_members_user_status_idx").on(table.userId, table.status),
}));

// People a manager has deactivated. Their org_members row moves here, so every
// membership check treats them as outside the organisation and they can join a
// different one. This row stops them rejoining this organisation, holds what a
// manager needs to reactivate them, and keeps what they logged before
// `deactivatedAt` in the organisation's totals until they withdraw it
// (`hoursWithdrawnAt`).
export const orgDeactivatedMembersTable = pgTable("org_deactivated_members", {
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("member"),
  joinedAt: timestamp("joined_at").notNull(),
  // The groups they were in, restored on reactivation.
  groups: jsonb("groups").$type<Array<{ groupId: string; role: string }>>().notNull().default([]),
  deactivatedAt: timestamp("deactivated_at").defaultNow().notNull(),
  hoursWithdrawnAt: timestamp("hours_withdrawn_at"),
}, (t) => ({
  membershipUnique: unique("org_deactivated_members_membership_unique").on(t.orgId, t.userId),
  userIdx: index("org_deactivated_members_user_idx").on(t.userId),
}));

// Email invites sent by an org manager from Organisation settings → Members.
// Each row is one pending invite; the recipient receives a join link
// containing the org's invite code. Revoking deletes the row. `resentAt`
// tracks the most recent re-send for display in the manager UI.
// `invitedByUserId` goes blank if the manager who sent it deletes their
// account (migration 0063); the invite itself stays pending.
export const orgInvitesTable = pgTable("org_invites", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  invitedByUserId: text("invited_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  sentAt: timestamp("sent_at").defaultNow().notNull(),
  resentAt: timestamp("resent_at"),
}, (t) => ({
  orgEmailUnique: unique("org_invites_org_email_unique").on(t.orgId, t.email),
  orgIdx: index("org_invites_org_idx").on(t.orgId),
}));

export const orgRegistrationsTable = pgTable("org_registrations", {
  id: text("id").primaryKey(),
  orgName: text("org_name").notNull(),
  type: text("type").notNull(),
  contactName: text("contact_name").notNull(),
  contactEmail: text("contact_email").notNull(),
  size: text("size"),
  purpose: text("purpose"),
  status: text("status").notNull().default("pending"),
  inviteCode: text("invite_code"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const orgMatchRatesTable = pgTable("org_match_rates", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  hourlyRate: numeric("hourly_rate", { precision: 10, scale: 4 }),
  donationMultiplier: numeric("donation_multiplier", { precision: 10, scale: 4 }),
  monthlyCapPerMember: numeric("monthly_cap_per_member", { precision: 12, scale: 2 }),
  onlyVerifiedHours: boolean("only_verified_hours").notNull().default(false),
  effectiveFrom: timestamp("effective_from").notNull(),
  effectiveTo: timestamp("effective_to"),
  createdBy: text("created_by").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const orgShareLinksTable = pgTable("org_share_links", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id),
  createdByUserId: text("created_by_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  // 'all' | 'summary' | 'timeline' | 'categories' | 'regions'
  scope: text("scope").notNull().default("all"),
  funderLabel: text("funder_label"),
  expiresAt: timestamp("expires_at"),
  revokedAt: timestamp("revoked_at"),
  viewCount: integer("view_count").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  orgIdx: index("org_share_links_org_idx").on(t.orgId),
}));

// API keys minted by org managers. The raw key is shown ONCE at creation
// time and never stored — only `keyHash` (sha256 of the raw key) is kept.
export const orgApiKeysTable = pgTable("org_api_keys", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  // First 8 chars of the raw key, useful for the UI to display "mi_orgk_abcd1234…"
  keyPrefix: text("key_prefix").notNull(),
  scopes: text("scopes").array().notNull().default(["hours.write", "members.read", "stats.read"]),
  lastUsedAt: timestamp("last_used_at"),
  revokedAt: timestamp("revoked_at"),
  createdBy: text("created_by").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  orgIdx: index("org_api_keys_org_idx").on(t.orgId),
}));

// Outbound webhook subscriptions. The `secret` is generated server-side and
// used to sign delivery payloads with HMAC-SHA256.
export const orgWebhooksTable = pgTable("org_webhooks", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  events: text("events").array().notNull(),
  enabled: boolean("enabled").notNull().default(true),
  // Set when retries are exhausted (24h window) and the endpoint is marked dead
  deadAt: timestamp("dead_at"),
  lastSuccessAt: timestamp("last_success_at"),
  lastFailureAt: timestamp("last_failure_at"),
  lastError: text("last_error"),
  createdBy: text("created_by").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  orgIdx: index("org_webhooks_org_idx").on(t.orgId),
}));

// Per-attempt delivery queue. The dispatcher polls rows where
// `status = 'pending' AND nextAttemptAt <= now()`.
export const webhookDeliveriesTable = pgTable("webhook_deliveries", {
  id: text("id").primaryKey(),
  webhookId: text("webhook_id").notNull().references(() => orgWebhooksTable.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("pending"), // pending | delivered | dead
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at").defaultNow().notNull(),
  firstAttemptAt: timestamp("first_attempt_at"),
  lastAttemptAt: timestamp("last_attempt_at"),
  deliveredAt: timestamp("delivered_at"),
  lastResponseStatus: integer("last_response_status"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  pendingIdx: index("webhook_deliveries_pending_idx").on(t.status, t.nextAttemptAt),
  webhookIdx: index("webhook_deliveries_webhook_idx").on(t.webhookId),
}));

// org_subscriptions: mirrors Stripe subscription state locally so the app can
// resolve a tier (and gated features) without hitting Stripe on every request.
// `tier` is the canonical app concept (free | team | org | enterprise). `status`
// follows Stripe's vocabulary (active | trialing | past_due | canceled | unpaid).
// `override` lets staff pin a tier for design partners regardless of Stripe.
export const orgSubscriptionsTable = pgTable("org_subscriptions", {
  orgId: text("org_id").primaryKey().references(() => organisationsTable.id, { onDelete: "cascade" }),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  tier: text("tier").notNull().default("free"),
  status: text("status").notNull().default("active"),
  currentPeriodEnd: timestamp("current_period_end"),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  override: text("override"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  customerIdx: index("org_subscriptions_customer_idx").on(t.stripeCustomerId),
}));

// Per-organisation SSO (OIDC) configuration. An org admin chooses a
// provider (google | microsoft), enters the email domain they own, and
// optionally a Microsoft Entra tenant ID. When `enforceSSO` is true,
// magic-link sign-in is blocked for that domain.
export const orgSsoConfigsTable = pgTable("org_sso_configs", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(), // 'google' | 'microsoft'
  domain: text("domain").notNull(),
  tenantId: text("tenant_id"), // Required for Microsoft Entra; ignored for Google
  enforceSSO: boolean("enforce_sso").notNull().default(false),
  status: text("status").notNull().default("pending"), // 'pending' | 'verified' | 'error'
  // Token placed as a DNS TXT record at _mi-sso-verify.<domain> to prove domain control.
  verificationToken: text("verification_token"),
  lastTestAt: timestamp("last_test_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  orgDomainUniq: unique("org_sso_configs_org_domain_uniq").on(table.orgId, table.domain),
  domainUniq: unique("org_sso_configs_domain_uniq").on(table.domain),
  orgIdx: index("org_sso_configs_org_idx").on(table.orgId),
}));

// Pulse surveys created by org managers. Members see active surveys on their
// home page; aggregated responses appear in the org dashboard.
export const orgSurveysTable = pgTable("org_surveys", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  // 'meaningfulness' | 'wellbeing' | 'custom'
  template: text("template").notNull(),
  question: text("question").notNull(),
  // 'one_off' | 'monthly' | 'quarterly'
  schedule: text("schedule").notNull(),
  anonymous: boolean("anonymous").notNull().default(true),
  // Optional custom labels for the five 1–5 rating buttons, stored as a JSON
  // array of exactly five short strings. NULL = use the template defaults
  // (backward compatible with surveys created before this column existed).
  scaleLabels: jsonb("scale_labels"),
  createdBy: text("created_by").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  archivedAt: timestamp("archived_at"),
}, (t) => ({
  orgIdx: index("org_surveys_org_idx").on(t.orgId),
}));

export const orgSurveyResponsesTable = pgTable("org_survey_responses", {
  id: text("id").primaryKey(),
  surveyId: text("survey_id").notNull().references(() => orgSurveysTable.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  // 'once' for one_off, 'YYYY-MM' for monthly, 'YYYY-Qn' for quarterly
  windowKey: text("window_key").notNull(),
  rating: integer("rating").notNull(),
  comment: text("comment"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  surveyIdx: index("org_survey_responses_survey_idx").on(t.surveyId),
  userWindowUnique: unique("org_survey_responses_user_window_unique").on(t.surveyId, t.userId, t.windowKey),
}));

// Per-org opt-out: a member can opt out of all surveys from their org without
// affecting other features (dashboard contribution, etc.).
export const orgSurveyOptOutsTable = pgTable("org_survey_opt_outs", {
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  pk: unique("org_survey_opt_outs_pk").on(t.orgId, t.userId),
}));

export const recordVerificationsTable = pgTable("record_verifications", {
  id: serial("id").primaryKey(),
  recordId: integer("record_id").notNull().references(() => impactRecordsTable.id, { onDelete: "cascade" }),
  orgId: text("org_id").notNull().references(() => organisationsTable.id),
  status: text("status").notNull().default("pending"),
  verifiedBy: text("verified_by").references(() => usersTable.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at"),
  reason: text("reason"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  recordOrgUnique: unique("record_verifications_record_org_unique").on(table.recordId, table.orgId),
  orgStatusIdx: index("record_verifications_org_status_idx").on(table.orgId, table.status),
}));

// One row per super-admin import of an org data export into a fresh
// organisation. Records provenance (source org), who imported, and a
// snapshot of non-restorable aggregates (e.g. survey aggregates) so the
// migrated org keeps its history even though responses aren't copied.
// `importedBy` goes blank if the person who ran the import deletes their
// account (migration 0063). The row must stay: org_migrated_activities
// rows are deleted with it.
export const orgMigrationsTable = pgTable("org_migrations", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  sourceOrgId: text("source_org_id").notNull(),
  sourceOrgName: text("source_org_name").notNull(),
  sourceDataSharingMode: text("source_data_sharing_mode").notNull(),
  exportedAt: timestamp("exported_at").notNull(),
  importedBy: text("imported_by").references(() => usersTable.id, { onDelete: "set null" }),
  membersInSource: integer("members_in_source").notNull().default(0),
  activitiesImported: integer("activities_imported").notNull().default(0),
  surveyAggregates: jsonb("survey_aggregates"),
  settingsApplied: jsonb("settings_applied"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  orgIdx: index("org_migrations_org_idx").on(t.orgId),
}));

// Historical activity records restored from an org data export. These are
// intentionally NOT impact_records: they belong to the organisation (not to
// a user account) and are clearly marked as migrated via this table and
// their migrationId. Member identity is kept as a label/email snapshot from
// the export; memberships themselves are re-established via the normal join
// flow of the new organisation.
export const orgMigratedActivitiesTable = pgTable("org_migrated_activities", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  migrationId: text("migration_id").notNull().references(() => orgMigrationsTable.id, { onDelete: "cascade" }),
  sourceRecordId: text("source_record_id").notNull(),
  memberName: text("member_name"),
  memberEmail: text("member_email"),
  entryDate: timestamp("entry_date").notNull(),
  name: text("name").notNull(),
  totalValue: numeric("total_value", { precision: 12, scale: 2 }).notNull(),
  totalHours: integer("total_hours").notNull(),
  source: text("source").notNull(),
  verified: boolean("verified").notNull().default(false),
  verificationStatus: text("verification_status"),
  activitiesJson: jsonb("activities_json"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  orgIdx: index("org_migrated_activities_org_idx").on(t.orgId),
  migrationIdx: index("org_migrated_activities_migration_idx").on(t.migrationId),
}));

export const orgAuditLogTable = pgTable("org_audit_log", {
  id: serial("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id),
  actorUserId: text("actor_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  orgIdx: index("org_audit_log_org_idx").on(table.orgId, table.createdAt),
}));

// Snapshot of everything deleted by the revoked-org purge job. One row per
// purged organisation, written in the same transaction as the deletes so a
// purge can never lose data without also losing its archive (and vice versa).
// `snapshot` holds the full JSON export of every org-owned table's rows;
// `counts` is a small { tableName: rowCount } summary for logging/audit.
// Deliberately no FK to organisations — the org row is gone after the purge.
export const orgPurgeArchivesTable = pgTable("org_purge_archives", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull(),
  orgName: text("org_name").notNull(),
  revokedAt: timestamp("revoked_at").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  counts: jsonb("counts").notNull(),
  purgedAt: timestamp("purged_at").defaultNow().notNull(),
}, (t) => ({
  orgIdx: index("org_purge_archives_org_idx").on(t.orgId),
}));

export type Organisation = typeof organisationsTable.$inferSelect;
export type OrgPurgeArchive = typeof orgPurgeArchivesTable.$inferSelect;
export type OrgMemberConsent = typeof orgMemberConsentsTable.$inferSelect;
export type OrgMember = typeof orgMembersTable.$inferSelect;
export type OrgRegistration = typeof orgRegistrationsTable.$inferSelect;
export type OrgMatchRate = typeof orgMatchRatesTable.$inferSelect;
export type OrgShareLink = typeof orgShareLinksTable.$inferSelect;
export type OrgApiKey = typeof orgApiKeysTable.$inferSelect;
export type OrgWebhook = typeof orgWebhooksTable.$inferSelect;
export type WebhookDelivery = typeof webhookDeliveriesTable.$inferSelect;
export type OrgSubscription = typeof orgSubscriptionsTable.$inferSelect;
export type OrgSsoConfig = typeof orgSsoConfigsTable.$inferSelect;
export type OrgSurvey = typeof orgSurveysTable.$inferSelect;
export type OrgSurveyResponse = typeof orgSurveyResponsesTable.$inferSelect;
export type OrgSurveyOptOut = typeof orgSurveyOptOutsTable.$inferSelect;
export type RecordVerification = typeof recordVerificationsTable.$inferSelect;
export type OrgAuditLog = typeof orgAuditLogTable.$inferSelect;
export type OrgMigration = typeof orgMigrationsTable.$inferSelect;
export type OrgMigratedActivity = typeof orgMigratedActivitiesTable.$inferSelect;

/**
 * Groups (clubs, teams) inside an organisation. Managers create and archive
 * them; members can be in several. Each activity counts for at most one
 * group (impact_records.org_group_id), so group totals add up to the
 * organisation total. Archived groups keep their history for reports.
 */
export const orgGroupsTable = pgTable("org_groups", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  orgNameUnique: unique("org_groups_org_name_unique").on(t.orgId, t.name),
  orgIdx: index("org_groups_org_idx").on(t.orgId),
}));

export const orgGroupMembersTable = pgTable("org_group_members", {
  groupId: text("group_id").notNull().references(() => orgGroupsTable.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  // 'member' | 'lead'. A lead sees their group's report and members.
  role: text("role").notNull().default("member"),
  joinedAt: timestamp("joined_at").defaultNow().notNull(),
}, (t) => ({
  membershipUnique: unique("org_group_members_membership_unique").on(t.groupId, t.userId),
  userIdx: index("org_group_members_user_idx").on(t.userId),
}));

/**
 * Group places saved for someone who isn't an active member yet (invited,
 * or waiting for approval), by email address. They are put in the groups
 * when their membership becomes active (lib/orgGroups.ts).
 */
export const orgPendingGroupMembersTable = pgTable("org_pending_group_members", {
  orgId: text("org_id").notNull().references(() => organisationsTable.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  groupId: text("group_id").notNull().references(() => orgGroupsTable.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("member"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  placementUnique: unique("org_pending_group_members_unique").on(t.orgId, t.email, t.groupId),
}));

/** The groups a pulse survey is for. None = the whole organisation. */
export const orgSurveyGroupsTable = pgTable("org_survey_groups", {
  surveyId: text("survey_id").notNull().references(() => orgSurveysTable.id, { onDelete: "cascade" }),
  groupId: text("group_id").notNull().references(() => orgGroupsTable.id, { onDelete: "cascade" }),
}, (t) => ({
  surveyGroupUnique: unique("org_survey_groups_unique").on(t.surveyId, t.groupId),
  groupIdx: index("org_survey_groups_group_idx").on(t.groupId),
}));

export type OrgGroup = typeof orgGroupsTable.$inferSelect;
export type OrgGroupMember = typeof orgGroupMembersTable.$inferSelect;
