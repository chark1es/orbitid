import { QueryClient, type Query } from "@tanstack/react-query";
import { ApiError } from "./api";

/** A route loader's request can fail just before its page mounts. Show that error instead of asking again. */
const failedJustNow = (query: Query<any, any, any, any>) =>
  query.state.status === "error" && Date.now() - query.state.errorUpdatedAt < 2_000;

class DashboardQueryClient extends QueryClient {
  /**
   * A loader's request can also be in flight when something is written. Its answer predates the write but would
   * arrive after it and count as fresh, so drop it. The page asks again when it mounts.
   */
  override invalidateQueries: QueryClient["invalidateQueries"] = async (filters, options) => {
    await this.cancelQueries({ ...filters, type: "inactive" });
    return super.invalidateQueries(filters, options);
  };
}

export function createQueryClient(): QueryClient {
  return new DashboardQueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) => !(error instanceof ApiError && error.status < 500) && failureCount < 2,
        refetchOnWindowFocus: false,
        refetchOnMount: (query) => !failedJustNow(query),
        retryOnMount: (query) => !failedJustNow(query),
        staleTime: 15_000,
      },
    },
  });
}
