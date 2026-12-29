import * as React from "react";
import {
  Button,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  cn,
  useMediaQuery,
} from "@orbitid/ui";
import { Plus, X } from "lucide-react";
import { CopyButton } from "./clipboard";
import type { RowData } from "@tanstack/react-table";
import { renderCell, stackedCell, type DashboardTable } from "../../../components/shared/table-model";
import { TableRows, VIRTUAL_THRESHOLD } from "../../../components/shared/table-rows";

/** The same cell templates supply the full desktop cells and the unwrapped stacked fields. */
export function RuledTable<T extends RowData>({ table, className, fullWidth, virtualize, hasControls }: {
  table: DashboardTable<T>;
  className?: string;
  fullWidth?: React.ReactElement<React.ComponentProps<typeof TableCell>>;
  virtualize?: boolean;
  /** Set when some rows offer nothing to focus. See `TableRows`. */
  hasControls?: (row: T) => boolean;
}) {
  const stacked = useMediaQuery("(max-width: 639px)");
  const headers = table.getHeaderGroups()[0].headers;
  // Filtering API keys can shrink the page count. Show the last available
  // page while retaining the requested URL page when the filter is cleared.
  const { pageIndex, pageSize } = table.atoms.pagination.get();
  const lastPage = Math.max(0, table.getPageCount() - 1);
  const rows = !table.options.manualPagination && pageIndex > lastPage
    ? table.getPrePaginatedRowModel().rows.slice(lastPage * pageSize)
    : table.getRowModel().rows;
  const virtual = !!virtualize && rows.length > VIRTUAL_THRESHOLD;
  const rowHasControls = React.useMemo(
    () => hasControls && ((row: (typeof rows)[number]) => hasControls(row.original)),
    [hasControls],
  );

  if (stacked) {
    return (
      <div className={cn("w-full border-y border-border", className)} data-slot="ruled-table-stack">
        <ul className="divide-y divide-border">
          {fullWidth ? <li className="min-w-0 px-3 py-3">{fullWidth.props.children}</li> : null}
          <TableRows rows={rows} virtual={virtual} hasControls={rowHasControls} stacked>
            {(row, props) => {
              const [primary, ...rest] = row.getAllCells();
              const action = rest.find(({ column }) => column.id === "actions");
              const fields = rest.filter((cell) => cell !== action);
              return (
                <li key={row.id} {...props} className="min-w-0 px-3 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 break-words">{stackedCell(renderCell(primary))}</div>
                    {action ? <div className="shrink-0">{stackedCell(renderCell(action))}</div> : null}
                  </div>
                  {fields.length > 0 ? (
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
      </div>
    );
  }

  return (
    <div className={cn("w-full border-y border-border", className)}>
      <Table
        aria-rowcount={virtual ? rows.length + 1 : undefined}
        className={cn(
          "[&_thead_tr]:border-border [&_thead_tr:hover]:bg-transparent",
          "[&_th]:h-9 [&_th]:text-[0.75rem] [&_th]:font-medium [&_th]:text-muted-foreground",
          "[&_td]:h-10 [&_td]:py-0 [&_tbody_tr]:border-border [&_tbody_tr:hover]:bg-muted/40",
        )}
      >
        <TableHeader>
          <TableRow aria-rowindex={virtual ? 1 : undefined}>
            {headers.map((header) => (
              <TableHead key={header.id} className={header.column.columnDef.meta?.headerClassName}>
                <table.FlexRender header={header} />
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {fullWidth ? <TableRow>{fullWidth}</TableRow> : null}
          <TableRows rows={rows} virtual={virtual} hasControls={rowHasControls}>
            {(row, props) => (
              <TableRow key={row.id} {...props}>
                {row.getAllCells().map((cell) => (
                  <React.Fragment key={cell.id}>{renderCell(cell)}</React.Fragment>
                ))}
              </TableRow>
            )}
          </TableRows>
        </TableBody>
      </Table>
    </div>
  );
}

export interface JsonEditorProps extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> {
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
}

export const JsonEditor = React.forwardRef<HTMLTextAreaElement, JsonEditorProps>(function JsonEditor(
  { value, onChange, error, className, rows = 12, ...props },
  ref,
) {
  return (
    <div className="space-y-1.5">
      <Textarea
        ref={ref}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        rows={rows}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cn("min-h-40 font-data text-xs leading-relaxed", error && "border-destructive", className)}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${props.id ?? "json"}-error` : undefined}
        {...props}
      />
      {error ? (
        <p id={`${props.id ?? "json"}-error`} className="text-xs font-medium text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
});

export function StringListEditor({
  values,
  onChange,
  placeholder = "https://example.com",
  addLabel = "Add item",
  emptyLabel = "No items yet.",
  inputType = "url",
}: {
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  addLabel?: string;
  emptyLabel?: string;
  inputType?: React.HTMLInputTypeAttribute;
}) {
  const update = (index: number, value: string) => {
    const next = [...values];
    next[index] = value;
    onChange(next);
  };
  return (
    <div className="space-y-2">
      {values.length === 0 ? <p className="text-xs text-muted-foreground">{emptyLabel}</p> : null}
      {values.map((value, index) => (
        <div key={index} className="flex items-center gap-2">
          <Input
            type={inputType}
            value={value}
            placeholder={placeholder}
            onChange={(event) => update(index, event.target.value)}
            className="font-data text-xs"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => onChange(values.filter((_, itemIndex) => itemIndex !== index))}
            title="Remove">
            <X className="size-4" aria-hidden />
            <span className="sr-only">Remove</span>
          </Button>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" onClick={() => onChange([...values, ""])}>
        <Plus className="size-4" aria-hidden />
        {addLabel}
      </Button>
    </div>
  );
}

export function EndpointRow({ label, description, url }: { label: string; description?: string; url: string }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-border py-2 last:border-b-0">
      <div className="min-w-0 space-y-0.5">
        <p className="text-[0.8125rem] font-medium">{label}</p>
        <code className="block truncate font-data text-xs text-muted-foreground">{url}</code>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      </div>
      <CopyButton value={url} size="icon-sm" variant="outline" />
    </div>
  );
}

export { StatusBadge } from "../../../components/shared/status-badge";
