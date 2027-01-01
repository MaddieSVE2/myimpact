import { describe, it, expect } from "vitest";
import { calculateImpact } from "../src/lib/impactData.js";
import {
  attributionShare,
  MAX_OTHERS,
  othersCountOf,
  othersField,
  sharedValue,
  withOthers,
  withOthersCount,
} from "../src/lib/attribution.js";
import { planRevaluation } from "../src/lib/revalueOneOff.js";
import { itemToEntry } from "../src/lib/emailActivity.js";
import * as client from "../../my-impact/src/lib/attribution.js";

const line = (activityId: string, quantity: number, hoursPerYear: number, othersCount?: number) => ({
  activityId,
  quantity,
  hoursPerYear,
  ...(othersCount === undefined ? {} : { othersCount }),
});

const custom = (othersCount?: number) => ({
  activityId: "custom_1",
  name: "Painted the village hall",
  quantity: 4,
  hoursPerYear: 6,
  valuePerUnit: 25,
  unit: "session",
  proxy: "A proxy",
  proxyYear: "2026",
  sdg: "Sustainable Cities and Communities",
  sdgColor: "#FD9D24",
  ...(othersCount === undefined ? {} : { othersCount }),
});

describe("attribution: sharing an activity's value with the others who took part", () => {
  it("reads the number of other people, and treats anything else as alone", () => {
    expect(othersCountOf({ othersCount: 3 })).toBe(3);
    expect(othersCountOf({ othersCount: "4" })).toBe(4);
    expect(othersCountOf({ othersCount: 2.9 })).toBe(2);
    expect(othersCountOf({ othersCount: MAX_OTHERS * 5 })).toBe(MAX_OTHERS);
    for (const alone of [{}, { othersCount: 0 }, { othersCount: -2 }, { othersCount: 0.5 }, { othersCount: "many" }, { othersCount: null }, null, "x"]) {
      expect(othersCountOf(alone)).toBe(0);
    }
  });

  it("gives the member an equal share", () => {
    expect(attributionShare(0)).toBe(1);
    expect(attributionShare(1)).toBe(0.5);
    expect(attributionShare(3)).toBe(0.25);
    expect(attributionShare(19)).toBe(0.05);
  });

  it("leaves an activity done alone exactly as it was", () => {
    const before = calculateImpact([line("tree_planting", 8, 4)], 0, 0, []);
    for (const alone of [line("tree_planting", 8, 4, 0), { ...line("tree_planting", 8, 4), othersCount: undefined }]) {
      expect(calculateImpact([alone], 0, 0, [])).toEqual(before);
    }
    expect(before.activityBreakdowns[0]).not.toHaveProperty("othersCount");
    expect(before.activityBreakdowns[0]).not.toHaveProperty("fullImpactValue");
  });

  it("shares only the activity value: hours, time contributed and personal growth stay whole", () => {
    const alone = calculateImpact([line("tree_planting", 8, 4)], 50, 2, []);
    const shared = calculateImpact([line("tree_planting", 8, 4, 3)], 50, 2, []);

    expect(shared.impactValue).toBeCloseTo(alone.impactValue / 4, 2);
    expect(shared.totalHours).toBe(alone.totalHours);
    expect(shared.contributionValue).toBe(alone.contributionValue);
    expect(shared.personalDevelopmentValue).toBe(alone.personalDevelopmentValue);
    expect(shared.donationsValue).toBe(50);
    expect(shared.totalValue).toBeCloseTo(alone.totalValue - alone.impactValue * 0.75, 2);

    // The saved line says how it was shared, and what it was before.
    expect(shared.activityBreakdowns[0]).toMatchObject({
      othersCount: 3,
      fullImpactValue: alone.activityBreakdowns[0]!.impactValue,
      hours: 4,
      quantity: 8,
      valuePerUnit: alone.activityBreakdowns[0]!.valuePerUnit,
    });
    expect(shared.sdgBreakdowns[0]!.value).toBeCloseTo(shared.impactValue, 2);
  });

  it("shares each line by its own answer", () => {
    const r = calculateImpact([line("tree_planting", 8, 4, 1), line("litter_picking", 3, 6)], 0, 0, []);
    const alone = calculateImpact([line("tree_planting", 8, 4), line("litter_picking", 3, 6)], 0, 0, []);
    expect(r.activityBreakdowns[0]!.impactValue).toBeCloseTo(alone.activityBreakdowns[0]!.impactValue / 2, 2);
    expect(r.activityBreakdowns[1]).toEqual(alone.activityBreakdowns[1]);
  });

  it("shares hour-valued and described activities the same way", () => {
    // One-off befriending is valued as time: 2 hours at £15, halved.
    const oneOff = calculateImpact([line("befriending", 1, 2, 1)], 0, 0, [], { oneOff: true });
    expect(oneOff.activityBreakdowns[0]).toMatchObject({ impactValue: 15, fullImpactValue: 30, othersCount: 1, hours: 2 });
    expect(oneOff.totalValue).toBe(15 + 2 * 12.71 + 2 * 15);

    const described = calculateImpact([], 0, 0, [custom(4)]);
    expect(described.activityBreakdowns[0]).toMatchObject({ impactValue: 20, fullImpactValue: 100, othersCount: 4, hours: 6 });
    expect(calculateImpact([], 0, 0, [custom()]).activityBreakdowns[0]!.impactValue).toBe(100);
  });

  it("rounds a shared value to pence", () => {
    expect(sharedValue(100, { othersCount: 2 })).toEqual({ impactValue: 33.33, othersCount: 2, fullImpactValue: 100 });
    expect(sharedValue(12.345, {})).toEqual({ impactValue: 12.35 });
  });

  it("puts each raw line's answer back on its parsed line", () => {
    const parsed = [line("tree_planting", 8, 4), line("litter_picking", 3, 6)];
    const raw = [{ ...parsed[0], othersCount: 5 }, { ...parsed[1], othersCount: 0 }];
    expect(withOthersCount(parsed, raw)).toEqual([{ ...parsed[0], othersCount: 5 }, parsed[1]]);
    expect(withOthersCount(parsed, undefined)).toEqual(parsed);
  });

  it("sets or takes off a line's answer", () => {
    expect(withOthers(line("tree_planting", 8, 4, 5), 2)).toEqual(line("tree_planting", 8, 4, 2));
    expect(withOthers(line("tree_planting", 8, 4, 5), 0)).toEqual(line("tree_planting", 8, 4));
    expect(othersField({ othersCount: 0 })).toEqual({});
  });

  it("keeps the share when a one-off entry is re-valued", () => {
    const activities = [line("befriending", 1, 2, 3)];
    // Saved the old way: a full year per entry, already shared between four.
    const old = calculateImpact(activities, 0, 0, [custom(1)]);
    const [change] = planRevaluation([
      {
        id: 1,
        userId: "u1",
        kind: "quick_log",
        entryDate: new Date("2026-06-01T00:00:00Z"),
        activitiesJson: activities,
        resultJson: old,
        donationsValue: 0,
        totalValue: old.totalValue,
        isOrgCopy: false,
      },
    ]);
    const lines = change!.result.activityBreakdowns;
    expect(lines.find((b) => b.activityId === "befriending")).toMatchObject({ impactValue: 7.5, fullImpactValue: 30, othersCount: 3 });
    expect(lines.find((b) => b.activityId === "custom_1")).toMatchObject({ impactValue: 50, fullImpactValue: 100, othersCount: 1 });
  });

  it("carries the number an emailed activity gave", () => {
    const item = { kind: "activity" as const, activityId: "litter_picking", quantity: 2, hours: 1.5, date: "2026-06-01", location: null, note: null };
    expect(itemToEntry({ ...item, othersCount: 3 }).activities).toEqual([{ activityId: "litter_picking", quantity: 2, hoursPerYear: 1.5, othersCount: 3 }]);
    expect(itemToEntry(item).activities).toEqual([{ activityId: "litter_picking", quantity: 2, hoursPerYear: 1.5 }]);
  });

  it("matches the web app's copy of the rule", () => {
    expect(client.MAX_OTHERS).toBe(MAX_OTHERS);
    for (const n of [undefined, null, -1, 0, 0.4, 1, 2, 3.7, "6", 19, 250, MAX_OTHERS, MAX_OTHERS + 1, Number.NaN, "lots"]) {
      expect(client.othersCountOf({ othersCount: n })).toBe(othersCountOf({ othersCount: n }));
      expect(client.attributionShare(n as number)).toBe(attributionShare(n as number));
      expect(client.othersField({ othersCount: n })).toEqual(othersField({ othersCount: n }));
    }
    expect(client.shareLabel(0)).toBe("all");
    expect(client.shareLabel(1)).toBe("half");
    expect(client.shareLabel(3)).toBe("a quarter");
    expect(client.shareLabel(6)).toBe("1/7");
    expect(client.othersLabel(1)).toBe("1 other person");
    expect(client.othersLabel(12)).toBe("12 other people");
  });
});
