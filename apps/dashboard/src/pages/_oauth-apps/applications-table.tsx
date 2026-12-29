import { useDataTable, useRowAction, type DataTableColumn } from "../../components/shared/table-model";
import { useMemo } from "react";
import { Button, TableCell } from "@orbitid/ui";
import { Eye, Pencil, Plus, Trash2 } from "lucide-react";
import { formatDate } from "../_config/settings";
import { EmptyState, RuledTable, TableSkeleton } from "../_config/ui";
import type { OAuthAppsController } from "./use-oauth-apps";
import { ownerLabel } from "../../lib/app-ownership";

export function ApplicationsTable({ ctl }: { ctl: OAuthAppsController }) {
  const { setDetail, setSelected, query, applications, organizations, openCreate } = ctl;
  const openEdit = useRowAction(ctl.openEdit);

  const columns = useMemo<DataTableColumn<(typeof applications)[number]>[]>(() => [
    {
      id: "application",
      header: "Application",
      cell: ({ row: { original: application } }) => (
        <TableCell className="text-sm font-medium">
          <span className="block max-w-[32ch] truncate" title={application.name}>{application.name}</span>
        </TableCell>
      ),
    },
    {
      id: "owner",
      header: "Owner",
      meta: { headerClassName: "hidden sm:table-cell" },
      cell: ({ row: { original: application } }) => (
        <TableCell className="hidden text-xs sm:table-cell">
          <span
            className={application.organization_id ? "block max-w-[24ch] truncate" : "text-muted-foreground"}
            title={ownerLabel(application.organization_id, organizations)}
          >
            {ownerLabel(application.organization_id, organizations)}
          </span>
        </TableCell>
      ),
    },
    {
      id: "client_id",
      header: "Client ID",
      meta: { headerClassName: "hidden xl:table-cell" },
      cell: ({ row: { original: application } }) => (
        <TableCell className="hidden xl:table-cell">
          <code className="block max-w-[18rem] truncate font-data text-xs" title={application.client_id}>{application.client_id}</code>
        </TableCell>
      ),
    },
    {
      id: "type",
      header: "Type",
      meta: { headerClassName: "hidden md:table-cell" },
      cell: ({ row: { original: application } }) => (
        <TableCell className="hidden text-xs text-muted-foreground md:table-cell">{application.public ? "Public" : "Confidential"}</TableCell>
      ),
    },
    {
      id: "redirect_uris",
      header: "Redirect URIs",
      meta: { headerClassName: "hidden text-right lg:table-cell" },
      cell: ({ row: { original: application } }) => (
        <TableCell className="hidden text-right font-data text-xs lg:table-cell">{application.redirect_uris.length}</TableCell>
      ),
    },
    {
      id: "pkce",
      header: "PKCE",
      meta: { headerClassName: "hidden lg:table-cell" },
      cell: ({ row: { original: application } }) => (
        <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">{application.pkce_required ? "Required" : "Optional"}</TableCell>
      ),
    },
    {
      id: "created",
      header: "Created",
      meta: { headerClassName: "hidden xl:table-cell" },
      cell: ({ row: { original: application } }) => (
        <TableCell className="hidden font-data text-xs text-muted-foreground xl:table-cell">{formatDate(application.created_at)}</TableCell>
      ),
    },
    {
      id: "actions",
      header: "Actions",
      meta: { headerClassName: "w-28 text-right" },
      cell: ({ row: { original: application } }) => (
        <TableCell>
          <div className="flex items-center justify-end gap-1">
            <Button variant="ghost" size="icon-sm" onClick={() => setDetail(application)} title="Details">
              <Eye className="size-4" aria-hidden />
              <span className="sr-only">Details for {application.name}</span>
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={() => openEdit(application)} title="Edit">
              <Pencil className="size-4" aria-hidden />
              <span className="sr-only">Edit {application.name}</span>
            </Button>
            <Button variant="ghost" size="icon-sm" className="text-destructive" onClick={() => setSelected(application)} title="Delete">
              <Trash2 className="size-4" aria-hidden />
              <span className="sr-only">Delete {application.name}</span>
            </Button>
          </div>
        </TableCell>
      ),
    },
  ], [organizations, setDetail, openEdit, setSelected]);
  const grid = useDataTable({ columns, rows: applications, rowKey: (application) => application.id });

  return (
    <>
      {query.isLoading ? (
        <TableSkeleton />
      ) : applications.length === 0 ? (
        <EmptyState
          compact
          title="No OAuth applications"
          description="Register a first-party or third-party application so users can sign in to it with OrbitID."
          action={
            <Button size="sm" onClick={openCreate}>
              <Plus className="size-4" aria-hidden /> Create application
            </Button>
          }
        />
      ) : (
        <RuledTable table={grid} virtualize />
      )}
    </>
  );
}
