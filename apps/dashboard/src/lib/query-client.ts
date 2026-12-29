import { QueryClient, type Query } from "@tanstack/react-query";
import { ApiError } from "./api";

type AnyQuery = Query<any, any, any, any>;

/** Route loaders start a page's requests before the page mounts. These rules keep that invisible to the page. */
class DashboardQueryClient extends QueryClient {
  /** Requests a loader started that failed before any component could show the error. */
  readonly #unshown = new WeakSet<AnyQuery>();

  constructor() {
    super();
    // Show such an error instead of asking again. Once a component has shown it, a later mount asks as usual.
    const ask = (query: AnyQuery) => !(query.state.status === "error" && this.#unshown.has(query));
    this.setDefaultOptions({
      queries: {
        retry: (failureCount, error) => !(error instanceof ApiError && error.status < 500) && failureCount < 2,
        refetchOnWindowFocus: false,
        refetchOnMount: ask,
        retryOnMount: ask,
        staleTime: 15_000,
      },
    });
    this.getQueryCache().subscribe((event) => {
      if (event.type === "observerRemoved") this.#unshown.delete(event.query);
    });
  }

  override prefetchQuery: QueryClient["prefetchQuery"] = async (options) => {
    await super.prefetchQuery(options);
    const query = this.getQueryCache().find({ queryKey: options.queryKey });
    if (query?.state.status === "error" && query.getObserversCount() === 0) this.#unshown.add(query);
  };

  /**
   * An answer requested before a write can arrive after it and would count as fresh. Query already replaces such a
   * request when it has older data to show, but reuses a first one, so cancel them all before asking again.
   */
  override invalidateQueries: QueryClient["invalidateQueries"] = async (filters, options) => {
    await this.cancelQueries(filters);
    return super.invalidateQueries(filters, options);
  };
}

export function createQueryClient(): QueryClient {
  return new DashboardQueryClient();
}
