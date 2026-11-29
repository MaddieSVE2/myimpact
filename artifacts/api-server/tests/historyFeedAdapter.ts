// Adapter for the pre-existing in-memory route-test database. The production
// SQL implementation is covered separately by dataLayer.test.ts.
type Row = Record<string, any>;
export function historyFeedAdapter(rows: Row[], conditions: Array<((r: Row) => boolean) | undefined>) {
  const eligible = rows.filter(r => conditions.every(c => !c || c(r)))
    .sort((a, b) => +b.entryDate - +a.entryDate || +b.createdAt - +a.createdAt || b.id - a.id);
  const personal = eligible.filter(r => !(r.source === "member-submitted" && r.submittedToOrgId != null));
  const links = eligible.filter(r => r.source === "member-submitted" && r.submittedToOrgId != null).map(t => {
    const p = personal.find(p => Number(p.resultJson?.orgRecordId) === t.id
      || t.sourceReportId === p.id
      || (["user", "retrospective"].includes(p.source) && +p.entryDate === +t.entryDate
        && JSON.stringify(p.activitiesJson) === JSON.stringify(t.activitiesJson)));
    return { twinId: t.id, personalId: p?.id ?? null, orgId: t.submittedToOrgId };
  });
  const suppressed = new Set(links.filter(l => l.personalId != null).map(l => l.twinId));
  return {
    rows: links, candidates: {},
    links: { __tableName: "history_links", personalId: { __col: "personalId" }, twinId: { __col: "twinId" } },
    canonical: (r: Row) => eligible.some(e => e.id === r.id) && !suppressed.has(r.id),
  };
}
