import { useDataTable, type DataTableColumn } from "../../components/shared/table-model";
import { useMemo } from "react";
import { Button, TableCell } from "@orbitid/ui";
import { Trash2 } from "lucide-react";
import type { ApiKeyJSON } from "@orbitid/shared";
import { formatDate } from "../_config/settings";
import { StatusBadge } from "../_config/ui";
import type { useTableState } from "../../lib/use-table-state";

export function useApiKeysTable(
  keys: ApiKeyJSON[],
  controls: ReturnType<typeof useTableState<never>>,
  filterType: string,
  filterText: string,
  onRevoke: (key: ApiKeyJSON) => void,
) {
  const columns = useMemo<DataTableColumn<(typeof keys)[number]>[]>(() => [
    {
      id: "name",
      header: "Name",
      accessorKey: "name",
      filterFn: ({ original: key }, _id, needle: string) =>
        key.name.toLowerCase().includes(needle) || key.subject.toLowerCase().includes(needle) || key.prefix.toLowerCase().includes(needle),
      cell: ({ row: { original: key } }) => (
        <TableCell>
          <div className="space-y-0.5">
            <p className="max-w-[28ch] truncate text-sm font-medium" title={key.name}>{key.name}</p>
            <code className="font-data text-xs text-muted-foreground">{key.prefix}…</code>
          </div>
        </TableCell>
      ),
    },
    {
      id: "subject",
      header: "Subject",
      accessorKey: "subject",
      filterFn: ({ original: key }, _id, type: string) => key.subject.startsWith("org_") === (type === "org"),
      cell: ({ row: { original: key } }) => (
        <TableCell>
          <div className="space-y-0.5">
            <p className="text-xs text-muted-foreground">{key.subject.startsWith("org_") ? "Organization" : "User"}</p>
            <code className="block max-w-[16rem] truncate font-data text-xs">{key.subject}</code>
          </div>
        </TableCell>
      ),
    },
    {
      id: "scopes",
      header: "Scopes",
      cell: ({ row: { original: key } }) => (
        <TableCell>
          <span className="block max-w-[18rem] truncate font-data text-xs text-muted-foreground">{key.scopes.join(", ")}</span>
        </TableCell>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row: { original: key } }) => (
        <TableCell>
          <StatusBadge status={key.revoked ? "revoked" : key.expiration && key.expiration < Date.now() ? "expired" : "active"} />
        </TableCell>
      ),
    },
    {
      id: "expires",
      header: "Expires",
      cell: ({ row: { original: key } }) => (
        <TableCell className="font-data text-xs text-muted-foreground">{formatDate(key.expiration)}</TableCell>
      ),
    },
    {
      id: "last_used",
      header: "Last used",
      cell: ({ row: { original: key } }) => (
        <TableCell className="font-data text-xs text-muted-foreground">{formatDate(key.last_used_at)}</TableCell>
      ),
    },
    {
      id: "actions",
      header: "Actions",
      meta: { headerClassName: "w-16 text-right" },
      cell: ({ row: { original: key } }) => (
        <TableCell className="text-right">
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-destructive"
            disabled={key.revoked}
            onClick={() => onRevoke(key)}
            title="Revoke">
            <Trash2 className="size-4" aria-hidden />
            <span className="sr-only">Revoke {key.name}</span>
          </Button>
        </TableCell>
      ),
    },
  ], [onRevoke]);
  const clientFilters = useMemo(() => {
    const needle = filterText.trim().toLowerCase();
    return [
      ...(filterType === "all" ? [] : [{ id: "subject", value: filterType }]),
      ...(needle ? [{ id: "name", value: needle }] : []),
    ];
  }, [filterType, filterText]);

  return useDataTable({ columns, rows: keys, rowKey: (key) => key.id, controls, clientFilters });
}
