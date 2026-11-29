import { useInfiniteQuery } from "@tanstack/react-query";
import { apiJson } from "@/lib/api";
import { createElement } from "react";

/** Explicit load-more; never drain the entire feed on mount. */
export function useCursorFeed<T, K extends string>(
  key: unknown[], path: string, field: K, enabled = true,
) {
  const query = useInfiniteQuery({
    queryKey: key,
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => apiJson<Record<K, T[]> & { nextCursor: string | null }>(
      `${path}${path.includes("?") ? "&" : "?"}limit=50${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
      { errorMessage: "Could not load records" },
    ),
    getNextPageParam: page => page.nextCursor ?? undefined,
  });
  return {
    ...query,
    data: query.data ? { [field]: query.data.pages.flatMap(p => p[field]) } as Record<K, T[]> : undefined,
  };
}

export function LoadMoreRecords({ feed }: {
  feed: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown; isFetchNextPageError: boolean };
}) {
  if (!feed.hasNextPage) return null;
  return createElement("button", {
    type: "button", disabled: feed.isFetchingNextPage, onClick: () => { void feed.fetchNextPage(); },
    className: "block mx-auto my-4 rounded-lg border border-border px-4 py-2 text-sm font-medium",
  }, feed.isFetchingNextPage ? "Loading…" : feed.isFetchNextPageError ? "Retry loading more" : "Load more");
}
