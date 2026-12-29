import type { FileRoutesByTo } from "../routeTree.gen";

export type PagePath = Exclude<keyof FileRoutesByTo, `/api/${string}` | `${string}/$`>;
