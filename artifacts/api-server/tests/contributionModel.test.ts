// Contribution data model: estimate-vs-actual reconciliation, activity
// location round-tripping, and reporting-period derivation.
//
// The core regression guarantee: any dataset containing NO
// annual_estimate/quick_log mix produces a ZERO adjustment, so every existing
// aggregation surface (recap, yoy, org stats, verified totals) returns
// byte-identical numbers for historical (all-'legacy') data.

import { describe, it, expect } from "vitest";
import {
  computeEstimateActualReconciliation,
  findDuplicateShareOrTwinRecords,
  normalizeActivityLocation,
  deriveReportingYear,
  parseRecordKind,
  RECORD_KINDS,
  VOLUNTEER_RATE,
  type ReconcilableRecord,
} from "../src/lib/contributionModel.js";

const PD_RATE = 15;

function record(opts: {
  kind?: string;
  userId?: string;
  entryDate?: string;
  reportingYear?: number | null;
  activities?: Array<{ activityId: string; impactValue: number; hours: number; category?: string; sdg?: string }>;
  donationsValue?: number;
  /** The National Living Wage the entry was saved with. */
  volunteerRate?: number;
}): ReconcilableRecord {
  const activities = opts.activities ?? [];
  const impact = activities.reduce((s, a) => s + a.impactValue, 0);
  const hours = activities.reduce((s, a) => s + a.hours, 0);
  const donations = opts.donationsValue ?? 0;
  const rate = opts.volunteerRate ?? VOLUNTEER_RATE;
  return {
    userId: opts.userId ?? "u1",
    kind: opts.kind ?? "legacy",
    entryDate: new Date(opts.entryDate ?? "2026-06-15T00:00:00Z"),
    reportingYear: opts.reportingYear,
    resultJson: {
      totalValue: impact + donations + hours * (rate + PD_RATE),
      totalHours: hours,
      impactValue: impact,
      contributionValue: hours * rate,
      donationsValue: donations,
      activityBreakdowns: activities.map((a) => ({
        activityId: a.activityId,
        activityName: a.activityId,
        category: a.category ?? "Community",
        sdg: a.sdg ?? "Good Health and Well-Being",
        sdgColor: "#4C9F38",
        impactValue: a.impactValue,
        hours: a.hours,
      })),
    },
  };
}

function rawTotals(records: ReconcilableRecord[]) {
  let totalValue = 0;
  let totalHours = 0;
  for (const r of records) {
    const j = r.resultJson as { totalValue: number; totalHours: number };
    totalValue += j.totalValue;
    totalHours += j.totalHours;
  }
  return { totalValue, totalHours };
}

describe("computeEstimateActualReconciliation", () => {
  it("legacy-only data (historical records) gets a zero adjustment — totals unchanged", () => {
    const records = [
      record({ kind: "legacy", activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }], donationsValue: 100 }),
      record({ kind: "legacy", activities: [{ activityId: "food_bank", impactValue: 2220, hours: 0 }] }),
      record({ kind: "recurring_confirmation", activities: [{ activityId: "community_garden", impactValue: 57.72, hours: 4 }] }),
      record({ kind: "bulk_retrospective", activities: [{ activityId: "recycling", impactValue: 32.76, hours: 0 }] }),
      record({ kind: "org_api", activities: [{ activityId: "org_attested", impactValue: 120, hours: 10 }] }),
    ];
    const recon = computeEstimateActualReconciliation(records);
    expect(recon.valueExcess).toBe(0);
    expect(recon.hoursExcess).toBe(0);
    expect(recon.donationExcess).toBe(0);
    expect(recon.activities).toEqual([]);
  });

  it("report share + its source report in the same set counts once (share is pure duplicate)", () => {
    const report = {
      ...record({ kind: "annual_estimate", activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
      id: 777,
    };
    const share = {
      ...record({ kind: "annual_estimate", activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
      id: 888,
      sourceReportId: 777,
    };
    const recon = computeEstimateActualReconciliation([report, share]);
    const shareJson = share.resultJson as { totalValue: number; totalHours: number };
    expect(recon.valueExcess).toBeCloseTo(shareJson.totalValue, 6);
    expect(recon.hoursExcess).toBeCloseTo(shareJson.totalHours, 6);
    // Per-activity detail carries the duplicate excess too, so activity /
    // category / SDG maps dedupe alongside the headline totals.
    const act = recon.activities.find(a => a.activityId === "community_garden");
    expect(act).toBeDefined();
    expect(act!.excessValue).toBeCloseTo(721.5, 6);
    expect(act!.excessHours).toBeCloseTo(50, 6);
  });

  it("report share WITHOUT its source report present (org aggregates after twin exclusion) is untouched", () => {
    const share = {
      ...record({ kind: "annual_estimate", activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
      id: 888,
      sourceReportId: 777, // report id 777 not in the input set
    };
    const recon = computeEstimateActualReconciliation([share]);
    expect(recon.valueExcess).toBe(0);
    expect(recon.hoursExcess).toBe(0);
  });

  it("report share still reconciles against quick logs when the source report is absent", () => {
    // Org side: the personal report is twin-excluded, but the member also
    // quick-logged actuals for the same activity — estimate-vs-actual
    // reconciliation must still apply to the share.
    const share = {
      ...record({ kind: "annual_estimate", activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
      id: 888,
      sourceReportId: 777,
    };
    const quick = record({ kind: "quick_log", entryDate: "2026-05-03T00:00:00Z", activities: [{ activityId: "community_garden", impactValue: 28.86, hours: 2 }] });
    const recon = computeEstimateActualReconciliation([share, quick]);
    expect(recon.hoursExcess).toBeCloseTo(2, 6);
  });

  it("estimate only: no adjustment", () => {
    const recon = computeEstimateActualReconciliation([
      record({ kind: "annual_estimate", activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
    ]);
    expect(recon.valueExcess).toBe(0);
    expect(recon.activities).toEqual([]);
  });

  it("actuals only: no adjustment", () => {
    const recon = computeEstimateActualReconciliation([
      record({ kind: "quick_log", activities: [{ activityId: "community_garden", impactValue: 28.86, hours: 2 }] }),
      record({ kind: "quick_log", activities: [{ activityId: "community_garden", impactValue: 28.86, hours: 2 }] }),
    ]);
    expect(recon.valueExcess).toBe(0);
    expect(recon.activities).toEqual([]);
  });

  it("mixed: same activity in estimate + quick logs counts once (greater of the two)", () => {
    // Annual estimate: 50h gardening (£721.50). Quick logged so far: 2h + 3h.
    const records = [
      record({ kind: "annual_estimate", activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
      record({ kind: "quick_log", entryDate: "2026-05-03T00:00:00Z", activities: [{ activityId: "community_garden", impactValue: 28.86, hours: 2 }] }),
      record({ kind: "quick_log", entryDate: "2026-05-10T00:00:00Z", activities: [{ activityId: "community_garden", impactValue: 43.29, hours: 3 }] }),
    ];
    const recon = computeEstimateActualReconciliation(records);
    // Logged (72.15, 5h) < estimated (721.50, 50h) → overlap removed = logged.
    expect(recon.hoursExcess).toBeCloseTo(5, 6);
    expect(recon.valueExcess).toBeCloseTo(72.15 + 5 * (VOLUNTEER_RATE + PD_RATE), 6);

    const raw = rawTotals(records);
    const headlineValue = raw.totalValue - recon.valueExcess;
    const headlineHours = raw.totalHours - recon.hoursExcess;
    // Headline equals the estimate-only totals (the greater side counted once).
    expect(headlineHours).toBeCloseTo(50, 6);
    expect(headlineValue).toBeCloseTo(721.5 + 50 * (VOLUNTEER_RATE + PD_RATE), 6);

    // Per-activity "Estimated: X / Logged so far: Y" detail.
    expect(recon.activities).toHaveLength(1);
    const a = recon.activities[0];
    expect(a.activityId).toBe("community_garden");
    expect(a.estimatedValue).toBeCloseTo(721.5, 2);
    expect(a.loggedValue).toBeCloseTo(72.15, 2);
    expect(a.countedValue).toBeCloseTo(721.5, 2);
    expect(a.estimatedHours).toBe(50);
    expect(a.loggedHours).toBe(5);
    expect(a.countedHours).toBe(50);
  });

  it("mixed with logged exceeding estimate: logged side wins", () => {
    const records = [
      record({ kind: "annual_estimate", activities: [{ activityId: "tutoring", impactValue: 231, hours: 10 }] }),
      record({ kind: "quick_log", activities: [{ activityId: "tutoring", impactValue: 693, hours: 30 }] }),
    ];
    const recon = computeEstimateActualReconciliation(records);
    const raw = rawTotals(records);
    expect(raw.totalHours - recon.hoursExcess).toBeCloseTo(30, 6);
    expect(raw.totalValue - recon.valueExcess).toBeCloseTo(693 + 30 * (VOLUNTEER_RATE + PD_RATE), 6);
    expect(recon.activities[0].countedValue).toBeCloseTo(693, 2);
  });

  it("takes overlapping hours off at the National Living Wage their own entry was saved with", () => {
    // An estimate saved at £12.21 an hour, then quick logs at £12.71.
    const records = [
      record({ kind: "annual_estimate", volunteerRate: 12.21, activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
      record({ kind: "quick_log", volunteerRate: 12.71, activities: [{ activityId: "community_garden", impactValue: 75, hours: 5 }] }),
    ];
    const recon = computeEstimateActualReconciliation(records);
    expect(recon.contributionExcess).toBeCloseTo(5 * 12.71, 6);
    expect(recon.valueExcess).toBeCloseTo(75 + 5 * (12.71 + PD_RATE), 6);
    // The estimate is counted, at its own rate.
    expect(rawTotals(records).totalValue - recon.valueExcess).toBeCloseTo(721.5 + 50 * (12.21 + PD_RATE), 6);
  });

  it("different activities never reconcile against each other", () => {
    const recon = computeEstimateActualReconciliation([
      record({ kind: "annual_estimate", activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
      record({ kind: "quick_log", activities: [{ activityId: "food_bank", impactValue: 185, hours: 0 }] }),
    ]);
    expect(recon.valueExcess).toBe(0);
    expect(recon.activities).toEqual([]);
  });

  it("cross-year: estimate in one year never reconciles against actuals in another", () => {
    const recon = computeEstimateActualReconciliation([
      record({ kind: "annual_estimate", entryDate: "2025-01-15T00:00:00Z", activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
      record({ kind: "quick_log", entryDate: "2026-05-03T00:00:00Z", activities: [{ activityId: "community_garden", impactValue: 28.86, hours: 2 }] }),
    ]);
    expect(recon.valueExcess).toBe(0);
    expect(recon.activities).toEqual([]);
  });

  it("explicit reportingYear takes precedence over entryDate year", () => {
    const recon = computeEstimateActualReconciliation([
      record({ kind: "annual_estimate", entryDate: "2025-12-31T00:00:00Z", reportingYear: 2026, activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
      record({ kind: "quick_log", entryDate: "2026-05-03T00:00:00Z", reportingYear: 2026, activities: [{ activityId: "community_garden", impactValue: 28.86, hours: 2 }] }),
    ]);
    expect(recon.activities).toHaveLength(1);
  });

  it("different users never reconcile against each other (org pipelines)", () => {
    const recon = computeEstimateActualReconciliation([
      record({ userId: "alice", kind: "annual_estimate", activities: [{ activityId: "community_garden", impactValue: 721.5, hours: 50 }] }),
      record({ userId: "bob", kind: "quick_log", activities: [{ activityId: "community_garden", impactValue: 28.86, hours: 2 }] }),
    ]);
    expect(recon.valueExcess).toBe(0);
  });

  it("donations follow the same once-per-year rule", () => {
    const records = [
      record({ kind: "annual_estimate", donationsValue: 120 }),
      record({ kind: "quick_log", donationsValue: 50 }),
    ];
    const recon = computeEstimateActualReconciliation(records);
    expect(recon.donationExcess).toBeCloseTo(50, 6);
    const raw = rawTotals(records);
    expect(raw.totalValue - recon.valueExcess).toBeCloseTo(120, 6);
  });
});

describe("normalizeActivityLocation", () => {
  it("round-trips a full structured location", () => {
    const input = {
      mode: "in_person",
      label: "Sunnybank Community Garden",
      postcode: "LS6 3HN",
      townCity: "Leeds",
      lat: 53.8195,
      lng: -1.5694,
      localAuthority: "Leeds",
      region: "Yorkshire and the Humber",
      country: "England",
    };
    expect(normalizeActivityLocation(input)).toEqual(input);
  });

  it("accepts 'Online / remote' and 'Multiple locations' as valid values", () => {
    expect(normalizeActivityLocation({ mode: "online" })?.mode).toBe("online");
    expect(normalizeActivityLocation({ mode: "multiple" })?.mode).toBe("multiple");
  });

  it("rejects junk: non-objects, empty objects, out-of-range coords", () => {
    expect(normalizeActivityLocation(null)).toBeNull();
    expect(normalizeActivityLocation("Leeds")).toBeNull();
    expect(normalizeActivityLocation([])).toBeNull();
    expect(normalizeActivityLocation({})).toBeNull();
    const loc = normalizeActivityLocation({ label: "x", lat: 999, lng: -720 });
    expect(loc?.lat).toBeNull();
    expect(loc?.lng).toBeNull();
  });

  it("trims and drops empty strings", () => {
    const loc = normalizeActivityLocation({ label: "  Park  ", postcode: "   " });
    expect(loc?.label).toBe("Park");
    expect(loc?.postcode).toBeNull();
  });
});

describe("deriveReportingYear / parseRecordKind", () => {
  it("derives the calendar year from the entry date", () => {
    expect(deriveReportingYear(new Date("2026-08-13T12:00:00Z"))).toBe(2026);
    expect(deriveReportingYear(new Date("2025-12-31T23:59:59Z"))).toBe(2025);
  });

  it("returns null (record still saves) for invalid/out-of-window dates", () => {
    expect(deriveReportingYear(new Date("invalid"))).toBeNull();
    expect(deriveReportingYear(new Date("1900-01-01T00:00:00Z"))).toBeNull();
    expect(deriveReportingYear(null)).toBeNull();
  });

  it("parses only known kinds", () => {
    for (const k of RECORD_KINDS) expect(parseRecordKind(k)).toBe(k);
    expect(parseRecordKind("estimate")).toBeNull();
    expect(parseRecordKind(42)).toBeNull();
    expect(parseRecordKind(undefined)).toBeNull();
  });
});

describe("org-submission personal twin dedupe", () => {
  const mkBreakdown = (activityId: string, impactValue: number, hours: number) => ({
    activityId,
    activityName: "Befriending or informal companionship support",
    category: "Community",
    sdg: "Good Health and Well-Being",
    sdgColor: "#4C9F38",
    impactValue,
    hours,
  });

  it("deduplicates a personal twin linked via resultJson.orgRecordId", () => {
    const entryDate = new Date("2026-07-26T00:00:00Z");
    const orgRow = {
      id: 75,
      userId: "u-1",
      kind: "legacy",
      source: "member-submitted",
      submittedToOrgId: "org-1",
      entryDate,
      resultJson: {
        totalValue: 8094.42,
        totalHours: 2,
        contributionValue: 24.42,
        activityBreakdowns: [mkBreakdown("befriending", 8040, 2)],
      },
    };
    const personalTwin = {
      id: 76,
      userId: "u-1",
      kind: "legacy",
      source: "user",
      submittedToOrgId: null,
      entryDate,
      resultJson: {
        totalValue: 8094.42,
        totalHours: 2,
        contributionValue: 24.42,
        orgRecordId: 75,
        activityBreakdowns: [mkBreakdown("befriending", 8040, 2)],
      },
    };
    const recon = computeEstimateActualReconciliation([orgRow, personalTwin]);
    expect(recon.valueExcess).toBeCloseTo(8094.42, 2);
    expect(recon.hoursExcess).toBe(2);
    expect(recon.activities).toHaveLength(1);
    expect(recon.activities[0]!.excessValue).toBe(8040);
    expect(recon.activities[0]!.excessHours).toBe(2);
  });

  it("deduplicates legacy unlinked twins matching on user, entryDate and activitiesJson", () => {
    const entryDate = new Date("2026-07-25T00:00:00Z");
    const activitiesJson = [{ activityId: "food_bank", quantity: 5, hoursPerYear: 5 }];
    const orgRow = {
      id: 70,
      userId: "u-1",
      kind: "legacy",
      source: "member-submitted",
      submittedToOrgId: "org-1",
      activitiesJson,
      entryDate,
      resultJson: {
        totalValue: 214.05,
        totalHours: 5,
        contributionValue: 61.05,
        activityBreakdowns: [mkBreakdown("food_bank", 75, 5)],
      },
    };
    const personalTwin = {
      id: 71,
      userId: "u-1",
      kind: "legacy",
      source: "user",
      submittedToOrgId: null,
      activitiesJson,
      entryDate,
      resultJson: {
        totalValue: 214.05,
        totalHours: 5,
        contributionValue: 61.05,
        activityBreakdowns: [mkBreakdown("food_bank", 75, 5)],
      },
    };
    const recon = computeEstimateActualReconciliation([orgRow, personalTwin]);
    expect(recon.valueExcess).toBeCloseTo(214.05, 2);
    expect(recon.hoursExcess).toBe(5);
  });

  describe("a shared report and its organisation copy", () => {
    const entryDate = new Date("2026-06-15T00:00:00Z");
    const activitiesJson = [{ activityId: "food_bank", quantity: 5, hoursPerYear: 5 }];
    const report = {
      id: 80,
      userId: "u-1",
      kind: "annual_estimate",
      source: "user",
      submittedToOrgId: null,
      activitiesJson,
      entryDate,
      resultJson: {
        totalValue: 214.05,
        totalHours: 5,
        contributionValue: 61.05,
        activityBreakdowns: [mkBreakdown("food_bank", 75, 5)],
      },
    };
    const share = {
      ...report,
      id: 81,
      source: "member-submitted",
      submittedToOrgId: "org-1",
      sourceReportId: 80,
    };
    const duplicateIds = (rows: Array<typeof report | typeof share>) =>
      [...findDuplicateShareOrTwinRecords(rows)].map((r) => r.id);

    it("drops only the copy, even when both list identical activities on the same date", () => {
      // The copy is linked by sourceReportId. It must not also be matched to
      // the report as an unlinked twin, or neither would be counted.
      expect(duplicateIds([report, share])).toEqual([81]);
      expect(duplicateIds([share, report])).toEqual([81]);
      const recon = computeEstimateActualReconciliation([report, share]);
      expect(recon.valueExcess).toBeCloseTo(214.05, 2);
      expect(recon.hoursExcess).toBe(5);
    });

    it("drops both copies and keeps the report when it is shared with two organisations", () => {
      const secondShare = { ...share, id: 82, submittedToOrgId: "org-2" };
      expect(duplicateIds([report, share, secondShare])).toEqual([81, 82]);
    });

    it("keeps a separate personal entry with the same activities and date", () => {
      const separate = { ...report, id: 83 };
      expect(duplicateIds([report, separate, share])).toEqual([81]);
    });
  });

  it("leaves a personal twin untouched when the org row is not in the input set", () => {
    const personalOnly = {
      id: 76,
      userId: "u-1",
      kind: "legacy",
      source: "user",
      submittedToOrgId: null,
      entryDate: new Date("2026-07-26T00:00:00Z"),
      resultJson: {
        totalValue: 8094.42,
        totalHours: 2,
        contributionValue: 24.42,
        orgRecordId: 75,
        activityBreakdowns: [mkBreakdown("befriending", 8040, 2)],
      },
    };
    const recon = computeEstimateActualReconciliation([personalOnly]);
    expect(recon.valueExcess).toBe(0);
    expect(recon.hoursExcess).toBe(0);
  });
});
