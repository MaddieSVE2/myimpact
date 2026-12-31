// Keep the skill inference equivalent to the member-facing skills helper.
// Aggregation stays server-side so dashboard responses contain no member rows.
const RULES: Array<[RegExp, string[]]> = [
  [/mentor|coach/i, ["Mentoring and coaching", "Communication", "Leadership"]],
  [/tutor|teach|literacy/i, ["Communication", "Public speaking"]],
  [/workshop|stem|coding/i, ["Public speaking", "Digital skills", "Project management"]],
  [/digital|computer|tech/i, ["Digital skills", "Communication"]],
  [/career|employability|cv|interview/i, ["Communication", "Mentoring and coaching"]],
  [/duke of edinburgh/i, ["Leadership", "Teamwork", "Problem solving", "Time management"]],
  [/fundrais/i, ["Project management", "Communication", "Teamwork"]],
  [/food bank|community|volunteer/i, ["Teamwork", "Time management"]],
  [/litter|clean|garden|conservation/i, ["Teamwork", "Problem solving"]],
  [/event|organis/i, ["Project management", "Teamwork"]],
  [/sport|cricket|cycling|football|swim/i, ["Teamwork", "Leadership"]],
];
const CATEGORY_SKILLS: Record<string, string[]> = {
  Education: ["Communication"], Mentoring: ["Mentoring and coaching", "Communication"],
  Community: ["Teamwork"], Environment: ["Teamwork"], "Sport & Active": ["Teamwork"],
  Fundraising: ["Project management"], "Health & Wellbeing": ["Communication"],
};
const SDGS: Record<string, { number: number; label: string; color: string }> = {
  Environment: { number: 13, label: "Climate Action", color: "#3F7E44" },
  Community: { number: 11, label: "Sustainable Cities & Communities", color: "#FD9D24" },
  Health: { number: 3, label: "Good Health & Wellbeing", color: "#4C9F38" },
  Education: { number: 4, label: "Quality Education", color: "#C5192D" },
  "Sport & Active": { number: 3, label: "Good Health & Wellbeing", color: "#4C9F38" },
  Fundraising: { number: 1, label: "No Poverty", color: "#E5243B" },
  Mentoring: { number: 10, label: "Reduced Inequalities", color: "#DD1367" },
  "Arts & Culture": { number: 4, label: "Quality Education", color: "#C5192D" },
  "Animal Welfare": { number: 15, label: "Life on Land", color: "#56C02B" },
  "Emergency Response": { number: 16, label: "Peace, Justice & Strong Institutions", color: "#00689D" },
};
const RECAP_EXTRA_RULES: Array<[RegExp, string[]]> = [
  [/befriend|companionship|isolated|lonely|neighbour|neighbor/i, ["Empathy and listening", "Communication", "Community support"]],
  [/caring|carer|care admin|family member/i, ["Care and advocacy", "Organisation", "Resilience"]],
  [/mental health|counsell|listening/i, ["Empathy and listening", "Communication", "Resilience"]],
  [/arts|creative|music|theatre|drama/i, ["Creativity", "Collaboration"]],
  [/recycl|food waste|energy|sustainable transport|cycling|walking|tree/i, ["Environmental stewardship", "Initiative"]],
  [/blood|first aid/i, ["Community support", "Reliability"]],
  [/admin|committee|trustee|coordinator|logistics/i, ["Organisation", "Project management", "Leadership"]],
];

/**
 * Infers transferable skills developed from a member's logged activity.
 * Builds on the org dashboard skill rules with extra coverage for caring,
 * befriending, environmental, and administrative activities.
 */
export function inferActivitySkills(activityName: string, category: string): string[] {
  const matched = new Set<string>();
  for (const [re, skills] of RULES) {
    if (re.test(activityName)) for (const s of skills) matched.add(s);
  }
  for (const [re, skills] of RECAP_EXTRA_RULES) {
    if (re.test(activityName)) for (const s of skills) matched.add(s);
  }
  if (!matched.size) {
    for (const s of CATEGORY_SKILLS[category] ?? ["Teamwork", "Community support"]) matched.add(s);
  }
  return [...matched];
}

export interface SummaryLine { memberId: string; category: string; activity: string; hours: number; socialValueGBP: number }
export function summarizeOrgActivities(lines: SummaryLine[]) {
  const active = new Set(lines.map(l => l.memberId)).size;
  const skills = new Map<string, { members: Set<string>; hours: number; activities: number }>();
  const top = new Map<string, { name: string; participants: Set<string>; hours: number; value: number }>();
  const sdgs = new Map<number, { number: number; label: string; color: string; value: number; hours: number; activities: number; members: Set<string> }>();
  let total = 0;
  for (const l of lines) {
    total += l.socialValueGBP;
    const t = top.get(l.activity) ?? { name: l.activity, participants: new Set(), hours: 0, value: 0 };
    t.participants.add(l.memberId); t.hours += l.hours; t.value += l.socialValueGBP; top.set(l.activity, t);
    const matched = new Set(RULES.filter(([re]) => re.test(l.activity)).flatMap(([, s]) => s));
    if (!matched.size) for (const s of CATEGORY_SKILLS[l.category] ?? ["Teamwork"]) matched.add(s);
    for (const skill of matched) {
      const s = skills.get(skill) ?? { members: new Set(), hours: 0, activities: 0 };
      s.members.add(l.memberId); s.hours += l.hours; s.activities++; skills.set(skill, s);
    }
    const def = SDGS[l.category];
    if (!def) continue;
    const s = sdgs.get(def.number) ?? { ...def, value: 0, hours: 0, activities: 0, members: new Set() };
    s.value += l.socialValueGBP; s.hours += l.hours; s.activities++; s.members.add(l.memberId); sdgs.set(def.number, s);
  }
  return {
    topActivities: [...top.values()].sort((a, b) => b.value - a.value).slice(0, 7).map(t => ({ ...t, participants: t.participants.size })),
    skills: [...skills].map(([skill, s]) => ({
      skill, students: s.members.size, hours: Math.round(s.hours), activities: s.activities,
      pct: active ? Math.round(s.members.size / active * 100) : 0,
    })).sort((a, b) => b.pct - a.pct || b.hours - a.hours).slice(0, 8),
    sdgs: [...sdgs.values()].sort((a, b) => b.value - a.value).map(s => ({
      ...s, members: s.members.size, pct: total > 0 ? Math.round(s.value / total * 100) : 0,
    })),
  };
}
