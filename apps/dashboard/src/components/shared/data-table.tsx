import { cloneElement, isValidElement, type ReactNode } from "react";
import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
  useMediaQuery,
} from "@orbitid/ui";
import { ArrowDown, ArrowUp, ArrowUpDown, TriangleAlert } from "lucide-react";
import { EmptyState } from "./empty-state";
import type { RowData } from "@tanstack/react-table";
import { renderCell, stackedCell, type DashboardTable } from "./table-model";
import { TableRows, VIRTUAL_THRESHOLD } from "./table-rows";

export { useDataTable, stackedCell, type DataTableColumn } from "./table-model";

/** An empty list inside the table frame gets the compact measure: a table is not a whole page. */
function tableEmpty(node: ReactNode): ReactNode {
  if (isValidElement<{ variant?: "compact" | "full" }>(node) && node.type === EmptyState) {
    return cloneElement(node, { variant: "compact" });
  }
  return node;
}

/** Shared arrow for the table header and the compact stacked sort control. */
function SortIcon({ active, descending }: { active: boolean; descending?: boolean }) {
  if (!active) return <ArrowUpDown className="size-4 text-muted-foreground/50" aria-hidden />;
  return descending ? <ArrowDown className="size-4" aria-hidden /> : <ArrowUp className="size-4" aria-hidden />;
}

/**
 * Dense data table: 40px rows, one rule between rows, a rule under the header, no zebra.
 * Below 640px the same columns become labelled stacked rows, so an actions column can never sit
 * off-screen. `onRowClick` is a mouse convenience; the row's own link carries the same destination
 * for the keyboard.
 */
export function DataTable<T extends RowData>({
  table,
  virtualize,
  isLoading = false,
  error,
  onRetry,
  empty,
  onRowClick,
  loadingRows = 8,
  className,
}: {
  table: DashboardTable<T>;
  virtualize?: boolean;
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty?: ReactNode;
  onRowClick?: (row: T) => void;
  loadingRows?: number;
  className?: string;
}) {
  const stacked = useMediaQuery("(max-width: 639px)");
  const headers = table.getHeaderGroups()[0].headers;
  const rows = table.getRowModel().rows;
  const virtual = !!virtualize && rows.length > VIRTUAL_THRESHOLD && !error && !isLoading;
  const columnCount = headers.length;
  const primaryId = headers.find(({ column }) => column.id !== "select" && column.id !== "actions")?.column.id;
  const selectColumn = headers.find(({ column }) => column.id === "select");
  const sortableColumns = headers.filter(({ column }) => column.getCanSort());

  const frame = "overflow-hidden rounded-[4px] border border-border";

  if (stacked) {
    const showToolbar = rows.length > 0 && (selectColumn || sortableColumns.length > 0);
    return (
      <div className={cn(frame, className)} aria-busy={isLoading || undefined}>
        {showToolbar ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-3 py-1.5">
            {selectColumn ? (
              <label className="flex items-center gap-2">
                <table.FlexRender header={selectColumn} />
                <span className="text-[0.6875rem] font-medium text-muted-foreground">
                  Select all
                </span>
              </label>
            ) : null}
            {sortableColumns.length > 0 ? (
              <div className="ml-auto flex flex-wrap items-center gap-1">
                <span className="text-[0.6875rem] font-medium text-muted-foreground">
                  Sort
                </span>
                <div role="group" aria-label="Sort columns" className="flex flex-wrap items-center gap-1">
                  {sortableColumns.map((header) => {
                    const { column } = header;
                    const active = !!column.getIsSorted();
                    const sortDescending = column.getIsSorted() === "desc";
                    const direction = sortDescending ? "descending" : "ascending";
                    const label = typeof column.columnDef.header === "string" ? column.columnDef.header : column.id;
                    return (
                      <button
                        key={column.id}
                        type="button"
                        onClick={column.getToggleSortingHandler()}
                        aria-pressed={active}
                        aria-label={
                          active
                            ? `Sort by ${label}, sorted ${direction}`
                            : `Sort by ${label}`
                        }
                        className="inline-flex min-h-6 items-center gap-1 rounded-sm px-1 text-[0.6875rem] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none aria-pressed:text-foreground"
                      >
                        <table.FlexRender header={header} />
                        <SortIcon active={active} descending={sortDescending} />
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
        {error ? (
          <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
            <TriangleAlert className="size-4 text-signal" aria-hidden />
            <p className="text-sm font-medium">Could not load this list</p>
            <p className="text-sm leading-6 text-muted-foreground">
              {error instanceof Error ? error.message : "The request failed."} Check that the server is running at the
              frontend API URL, then try again.
            </p>
            {onRetry ? (
              <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                Try again
              </Button>
            ) : null}
          </div>
        ) : isLoading ? (
          <ul data-slot="data-table-stack" aria-busy="true" className="divide-y divide-border">
            {Array.from({ length: Math.min(loadingRows, 6) }).map((_, index) => (
              <li key={`loading-${index}`} className="space-y-2 px-3 py-3">
                <div className="h-3 w-2/3 animate-pulse rounded-sm bg-muted" />
                <div className="h-2.5 w-1/2 animate-pulse rounded-sm bg-muted" />
              </li>
            ))}
          </ul>
        ) : rows.length === 0 ? (
          <div data-slot="data-table-stack">{tableEmpty(empty) ?? <EmptyState variant="compact" title="Nothing here yet" />}</div>
        ) : (
          <ul data-slot="data-table-stack" className="divide-y divide-border">
            <TableRows rows={rows} virtual={virtual} stacked>
              {(row, props) => {
                const cells = row.getAllCells();
                const leading = cells.filter(({ column }) => column.id === "select");
                const primary = cells.filter(({ column }) => column.id === primaryId);
                const fields = cells.filter(({ column }) => !["select", "actions", primaryId].includes(column.id));
                const actions = cells.filter(({ column }) => column.id === "actions");
                return (
                  <li
                    key={row.id}
                    {...props}
                    className={cn("min-w-0 px-3 py-3", onRowClick && "cursor-pointer")}
                    onClick={
                      onRowClick
                        ? (event) => {
                            const target = event.target as HTMLElement | null;
                            if (target?.closest("a,button,input,label,select,textarea")) return;
                            onRowClick(row.original);
                          }
                        : undefined
                    }
                  >
                    <div className="flex items-start gap-2">
                      {leading.map((cell) => (
                        <div key={cell.id} className="pt-0.5">
                          {stackedCell(renderCell(cell))}
                        </div>
                      ))}
                      <div className="min-w-0 flex-1 space-y-1 break-words">
                        {primary.map((cell) => (
                          <div key={cell.id}>{stackedCell(renderCell(cell))}</div>
                        ))}
                      </div>
                      {actions.map((cell) => (
                        <div key={cell.id} className="shrink-0">
                          {stackedCell(renderCell(cell))}
                        </div>
                      ))}
                    </div>
                    {fields.length > 0 ? (
                      // One explicit minmax track: an implicit auto column is sized by its content, so a
                      // 200-character value would make the whole card wider than the phone.
                      <dl className="mt-2.5 grid grid-cols-[minmax(0,1fr)] gap-1 border-t border-border pt-2">
                        {fields.map((cell) => (
                          <div key={cell.id} className="flex min-w-0 items-baseline justify-between gap-4">
                            <dt className="text-[0.6875rem] font-medium text-muted-foreground">
                              {typeof cell.column.columnDef.header === "string" ? cell.column.columnDef.header : cell.column.id}
                            </dt>
                            <dd className="min-w-0 overflow-hidden text-right break-words [&_.font-data]:break-all [&_span]:align-baseline">{stackedCell(renderCell(cell))}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                  </li>
                );
              }}
            </TableRows>
          </ul>
        )}
        {isLoading && rows.length > 0 ? (
          <div className="flex items-center gap-2 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
            <span className="size-1.5 rounded-full bg-caution" aria-hidden /> Refreshing
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className={cn(frame, className)} aria-busy={isLoading || undefined}>
      <Table aria-rowcount={virtual ? rows.length + 1 : undefined}>
        <TableHeader>
          <TableRow aria-rowindex={virtual ? 1 : undefined} className="hover:bg-transparent">
            {headers.map((header) => {
              const { column } = header;
              const active = !!column.getIsSorted();
              const sortDescending = column.getIsSorted() === "desc";
              return (
                <TableHead
                  key={column.id}
                  aria-sort={column.getCanSort() ? (active ? (sortDescending ? "descending" : "ascending") : "none") : undefined}
                  className={cn(
                    "h-9 whitespace-nowrap text-[0.75rem] font-medium text-muted-foreground",
                    column.columnDef.meta?.headerClassName,
                  )}
                >
                  {column.getCanSort() ? (
                    <button
                      type="button"
                      onClick={column.getToggleSortingHandler()}
                      className="-ml-1 inline-flex items-center gap-1 rounded-sm px-1 py-0.5 leading-none control-optical transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                      aria-label={`Sort by ${typeof column.columnDef.header === "string" ? column.columnDef.header : column.id}`}
                    >
                      <table.FlexRender header={header} />
                      <SortIcon active={active} descending={sortDescending} />
                    </button>
                  ) : (
                    <table.FlexRender header={header} />
                  )}
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {error ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={columnCount} className="h-auto py-12">
                <div className="mx-auto flex max-w-md flex-col items-center gap-2 text-center">
                  <TriangleAlert className="size-4 text-signal" aria-hidden />
                  <p className="text-sm font-medium">Could not load this list</p>
                  <p className="text-sm leading-6 text-muted-foreground">
                    {error instanceof Error ? error.message : "The request failed."} Check that the server is running at
                    the frontend API URL, then try again.
                  </p>
                  {onRetry ? (
                    <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                      Try again
                    </Button>
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
          ) : isLoading ? (
            Array.from({ length: loadingRows }).map((_, index) => (
              <TableRow key={`loading-${index}`} className="hover:bg-transparent">
                {headers.map(({ column }) => (
                  <TableCell key={column.id} className={cn("h-10 py-0", column.columnDef.meta?.className)}>
                    <div className="h-2.5 w-full max-w-32 animate-pulse rounded-sm bg-muted" />
                  </TableCell>
                ))}
              </TableRow>
            ))
          ) : rows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={columnCount} className="h-auto p-0">
                {tableEmpty(empty) ?? <EmptyState variant="compact" title="Nothing here yet" />}
              </TableCell>
            </TableRow>
          ) : (
            <TableRows rows={rows} virtual={virtual}>
              {(row, props) => (
                <TableRow
                  key={row.id}
                  {...props}
                  onClick={
                    onRowClick
                      ? (event) => {
                          const target = event.target as HTMLElement | null;
                          if (target?.closest("a,button,input,label,select,textarea")) return;
                          onRowClick(row.original);
                        }
                      : undefined
                  }
                  className={cn(onRowClick && "cursor-pointer")}
                >
                  {row.getAllCells().map((cell) => (
                    <TableCell key={cell.id} className={cn("h-10 py-0", cell.column.columnDef.meta?.className)}>
                      {renderCell(cell)}
                    </TableCell>
                  ))}
                </TableRow>
              )}
            </TableRows>
          )}
        </TableBody>
      </Table>
      {isLoading && rows.length > 0 ? (
        <div className="flex items-center gap-2 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
          <span className="size-1.5 rounded-full bg-caution" aria-hidden /> Refreshing
        </div>
      ) : null}
    </div>
  );
}
