import { isValidElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  columnFilteringFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  functionalUpdate,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type Cell,
  type ColumnDef,
  type ColumnFiltersState,
  type RowData,
  type RowSelectionState,
} from "@tanstack/react-table";
import { Checkbox, TableCell, cn } from "@orbitid/ui";
import type { useTableState } from "../../lib/use-table-state";

interface ColumnStyle {
  className?: string;
  headerClassName?: string;
}

const features = tableFeatures({
  columnMeta: {} as ColumnStyle,
  columnFilteringFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
});

export type DataTableColumn<T extends RowData> = ColumnDef<typeof features, T>;
export type DashboardTable<T extends RowData> = ReturnType<typeof useDataTable<T>>;

type Controls = Pick<ReturnType<typeof useTableState>, "page" | "limit" | "setPage"> &
  Partial<Pick<ReturnType<typeof useTableState>, "setLimit" | "sorting" | "onSortingChange" | "query" | "columnFilters">>;

const emptyRows: never[] = [];

export function useDataTable<T extends RowData>({
  columns, rows, rowKey, controls, total, selection, clientFilters,
}: {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  controls?: Controls;
  total?: number;
  selection?: ReturnType<typeof usePageSelection>;
  clientFilters?: ColumnFiltersState;
}) {
  const pageIndex = (controls?.page ?? 1) - 1;
  const pageSize = controls?.limit ?? 20;
  const pagination = useMemo(() => ({ pageIndex, pageSize }), [pageIndex, pageSize]);

  // The URL (or the enclosing detail tab) owns every change. Never reset it on a
  // data refresh, including when Query delivers the previous page as placeholder data.
  return useTable({
    features,
    columns,
    data: rows.length ? rows : emptyRows,
    getRowId: rowKey,
    rowCount: total,
    manualPagination: !clientFilters || !controls,
    manualFiltering: !clientFilters,
    manualSorting: true,
    autoResetPageIndex: false,
    enableSorting: !!controls?.onSortingChange,
    enableSortingRemoval: false,
    enableMultiSort: false,
    sortDescFirst: false,
    enableRowSelection: !!selection,
    state: {
      pagination,
      sorting: controls?.sorting,
      globalFilter: clientFilters ? undefined : controls?.query,
      columnFilters: clientFilters ?? controls?.columnFilters,
      rowSelection: selection?.rowSelection,
    },
    onSortingChange: controls?.onSortingChange,
    onRowSelectionChange: selection?.setRowSelection,
    onPaginationChange: (update) => {
      const next = functionalUpdate(update, pagination);
      if (next.pageSize !== pageSize) controls?.setLimit?.(next.pageSize);
      else controls?.setPage(next.pageIndex + 1);
    },
  }, () => null);
}

// Templates are pure render callbacks. Read the element before rendering so a
// supplied TableCell can be unwrapped on mobile without mounting a td in a dd.
export function renderCell<T extends RowData>(cell: Cell<typeof features, T>): ReactNode {
  const template = cell.column.columnDef.cell;
  return typeof template === "function" ? template(cell.getContext()) : template;
}

/**
 * A page can hand a column a cell that is a `<TableCell>` (some tables share cell markup with their
 * desktop row). The stacked layout is not a table, so unwrap it into a `<div>` carrying the cell's
 * class names and children: a `<td>` inside a `<div>`/`<dd>` is invalid HTML and React warns about it.
 */
export function stackedCell(node: ReactNode): ReactNode {
  if (!isValidElement<{ children?: ReactNode; className?: string }>(node) || node.type !== TableCell) return node;
  const classes = node.props.className?.split(" ").filter((name) => name !== "hidden" && !name.endsWith(":table-cell"));
  return <div className={cn("min-w-0", classes)}>{node.props.children}</div>;
}

// Controllers recreate their event handlers when a dialog draft changes.
// Keep column identities stable while always invoking the latest committed handler.
export function useRowAction<T>(action: (row: T) => void) {
  const latest = useRef(action);
  useLayoutEffect(() => { latest.current = action; }, [action]);
  return useCallback((row: T) => latest.current(row), []);
}

export function usePageSelection(searchParams: URLSearchParams) {
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  useEffect(() => setRowSelection({}), [searchParams]);
  const selected = useMemo(() => new Set(Object.keys(rowSelection)), [rowSelection]);
  return { rowSelection, setRowSelection, selected, clear: () => setRowSelection({}) };
}

export function selectionColumn<T extends RowData>(label: string, name: (row: T) => string): DataTableColumn<T> {
  return {
    id: "select",
    meta: { className: "w-9", headerClassName: "w-9" },
    header: ({ table }) => (
      <Checkbox
        checked={table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? "indeterminate" : false}
        onCheckedChange={(checked) => table.toggleAllPageRowsSelected(checked === true)}
        aria-label={label}
      />
    ),
    cell: ({ row }) => (
      <Checkbox
        checked={row.getIsSelected()}
        onCheckedChange={(checked) => row.toggleSelected(checked === true)}
        aria-label={`Select ${name(row.original)}`}
      />
    ),
  };
}
