import { useQuery } from "@tanstack/react-query";
import type { ImpactHistoryResponse } from "@workspace/api-client-react";
import { apiJson } from "@/lib/api";

// Internal summary contract: records contain only chart/milestone inputs,
// never a full calculation. Do not use these rows to edit a record.
export function useImpactHistorySummary(userId: string, enabled: boolean, filters: { year?: number; q?: string; tags?: string } = {}) {
  const params = new URLSearchParams({ view: "summary" });
  for (const [k, v] of Object.entries(filters)) if (v !== undefined) params.set(k, String(v));
  return useQuery<ImpactHistoryResponse>({
    queryKey: ["/api/impact/history", "summary", userId, filters],
    enabled,
    queryFn: () => apiJson(`/api/impact/history?${params}`),
  });
}
