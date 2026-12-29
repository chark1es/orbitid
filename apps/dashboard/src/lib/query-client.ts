import { QueryClient, type Query } from "@tanstack/react-query";
import { ApiError } from "./api";

type AnyQuery = Query<any, any, any, any>;

/** Route loaders start a page's requests before the page mounts. These rules keep that invisible to the page. */
export class DashboardQueryClient extends QueryClient {
  /** Requests this navigation's loaders started that failed before any component could show the error. */
  #unshown = new WeakSet<AnyQuery>();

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
      if (event.type !== "observerRemoved") return;
      const { query } = event;
      // Strict Mode unsubscribes and subscribes again at once. Only a component that is gone has shown the error.
      queueMicrotask(() => {
        if (query.getObserversCount() === 0) this.#unshown.delete(query);
      });
    });
  }

  /** Forget failures of the page that was being opened, so they cannot silence the next one. */
  startNavigation() {
    this.#unshown = new WeakSet();
  }

  override prefetchQuery: QueryClient["prefetchQuery"] = async (options) => {
    const unshown = this.#unshown;
    await super.prefetchQuery(options);
    const query = this.getQueryCache().find({ queryKey: options.queryKey });
    if (query?.state.status === "error" && query.getObserversCount() === 0) unshown.add(query);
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
