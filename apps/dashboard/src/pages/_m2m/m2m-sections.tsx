import { useDataTable, useRowAction, type DataTableColumn } from "../../components/shared/table-model";
import { useMemo } from "react";
import { Button, TableCell } from "@orbitid/ui";
import { Pencil, Plus, RefreshCw, RotateCw, Trash2 } from "lucide-react";
import { errorMessage, formatDate, formatJson } from "../_config/settings";
import { EmptyState, ErrorAlert, RuledTable, StatusBadge, TableSkeleton } from "../_config/ui";
import type { M2MController } from "./use-m2m";

function useMachineName(machines: M2MController["machines"]) {
  return useMemo(() => {
    const names = new Map(machines.map((machine) => [machine.id, machine.name]));
    return (id: string) => names.get(id) ?? id;
  }, [machines]);
}

export function MachinesSection({ ctl }: { ctl: M2MController }) {
  const { setRotating, machinesQuery, machines, openCreate } = ctl;
  const openEdit = useRowAction(ctl.openEdit);

  const machineName = useMachineName(machines);
  const columns = useMemo<DataTableColumn<(typeof machines)[number]>[]>(() => [
    {
      id: "machine",
      header: "Machine",
      cell: ({ row: { original: machine } }) => (
        <TableCell>
          <div className="flex min-w-0 max-w-[26rem] items-baseline gap-2">
            <p className="truncate text-sm font-medium" title={machine.name}>
              {machine.name}
            </p>
            <code className="min-w-0 truncate font-data text-xs text-muted-foreground" title={machine.id}>
              {machine.id}
            </code>
          </div>
        </TableCell>
      ),
    },
    {
      id: "scoped_machines",
      header: "Scoped machines",
      meta: { headerClassName: "hidden xl:table-cell" },
      cell: ({ row: { original: machine } }) => (
        <TableCell className="hidden xl:table-cell">
          {(machine.scoped_machines ?? []).length === 0 ? (
            <span className="text-xs text-muted-foreground">None</span>
          ) : (
            <span className="block max-w-[18rem] truncate text-xs text-muted-foreground">
              {machine.scoped_machines.map((id) => machineName(id)).join(", ")}
            </span>
          )}
        </TableCell>
      ),
    },
    {
      id: "default_ttl",
      header: "Default TTL",
      meta: { headerClassName: "text-right" },
      cell: ({ row: { original: machine } }) => (
        <TableCell className="text-right font-data text-xs">{machine.default_token_ttl}s</TableCell>
      ),
    },
    {
      id: "created",
      header: "Created",
      meta: { headerClassName: "hidden lg:table-cell" },
      cell: ({ row: { original: machine } }) => (
        <TableCell className="hidden font-data text-xs text-muted-foreground lg:table-cell">{formatDate(machine.created_at)}</TableCell>
      ),
    },
    {
      id: "actions",
      header: "Actions",
      meta: { headerClassName: "w-24 text-right" },
      cell: ({ row: { original: machine } }) => (
        <TableCell>
          <div className="flex items-center justify-end gap-1">
            <Button variant="ghost" size="icon-sm" onClick={() => setRotating(machine)} title="Rotate secret">
              <RotateCw className="size-4" aria-hidden />
              <span className="sr-only">Rotate secret for {machine.name}</span>
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={() => openEdit(machine)} title="Edit">
              <Pencil className="size-4" aria-hidden />
              <span className="sr-only">Edit {machine.name}</span>
            </Button>
          </div>
        </TableCell>
      ),
    },
  ], [machineName, setRotating, openEdit]);
  const grid = useDataTable({ columns, rows: machines, rowKey: (machine) => machine.id });

  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-heading">Machines</h2>
        <p className="text-xs text-muted-foreground">Secrets are shown once. Scoped machines can exchange identity for downstream tokens.</p>
      </div>
      {machinesQuery.error ? (
        <ErrorAlert error={errorMessage(machinesQuery.error)} onRetry={() => void machinesQuery.refetch()} />
      ) : machinesQuery.isLoading ? (
        <TableSkeleton />
      ) : machines.length === 0 ? (
        <EmptyState
          compact
          title="No machines"
          description="Create a machine for a service that authenticates without a user session."
          action={
            <Button size="sm" onClick={openCreate}>
              <Plus className="size-4" aria-hidden /> Create machine
            </Button>
          }
        />
      ) : (
        <RuledTable table={grid} virtualize />
      )}
    </section>
  );
}

export function TokensSection({ ctl }: { ctl: M2MController }) {
  const { setRevoking, tokensQuery, tokens } = ctl;
  const machineName = useMachineName(ctl.machines);

  const columns = useMemo<DataTableColumn<(typeof tokens)[number]>[]>(() => [
    {
      id: "machine",
      header: "Machine",
      cell: ({ row: { original: token } }) => (
        <TableCell className="text-sm">
          <span className="block max-w-[24ch] truncate" title={machineName(token.machine_id)}>
            {machineName(token.machine_id)}
          </span>
        </TableCell>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row: { original: token } }) => (
        <TableCell>
          <StatusBadge status={token.revoked ? "revoked" : token.expired ? "expired" : "active"} />
        </TableCell>
      ),
    },
    {
      id: "expires",
      header: "Expires",
      meta: { headerClassName: "hidden xl:table-cell" },
      cell: ({ row: { original: token } }) => (
        <TableCell className="hidden font-data text-xs text-muted-foreground xl:table-cell">{formatDate(token.expiration)}</TableCell>
      ),
    },
    {
      id: "claims",
      header: "Claims",
      meta: { headerClassName: "hidden xl:table-cell" },
      cell: ({ row: { original: token } }) => (
        <TableCell className="hidden xl:table-cell">
          {token.claims && Object.keys(token.claims).length > 0 ? (
            <code className="block max-w-[20rem] truncate font-data text-xs">{formatJson(token.claims)}</code>
          ) : (
            <span className="text-xs text-muted-foreground">None</span>
          )}
        </TableCell>
      ),
    },
    {
      id: "created",
      header: "Created",
      meta: { headerClassName: "hidden lg:table-cell" },
      cell: ({ row: { original: token } }) => (
        <TableCell className="hidden font-data text-xs text-muted-foreground lg:table-cell">{formatDate(token.created_at)}</TableCell>
      ),
    },
    {
      id: "actions",
      header: "Actions",
      meta: { headerClassName: "w-16 text-right" },
      cell: ({ row: { original: token } }) => (
        <TableCell className="text-right">
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-destructive"
            disabled={token.revoked}
            onClick={() => setRevoking(token)}
            title="Revoke">
            <Trash2 className="size-4" aria-hidden />
            <span className="sr-only">Revoke token</span>
          </Button>
        </TableCell>
      ),
    },
  ], [machineName, setRevoking]);
  const grid = useDataTable({ columns, rows: tokens, rowKey: (token) => token.id });

  return (
    <section className="space-y-3 border-t border-border pt-6">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-heading">Tokens</h2>
        <div className="flex items-center gap-3">
          <p className="hidden text-xs text-muted-foreground sm:block">Revoking a token invalidates it immediately.</p>
          <Button variant="ghost" size="icon-sm" onClick={() => void tokensQuery.refetch()} title="Refresh">
            <RefreshCw className="size-4" aria-hidden />
            <span className="sr-only">Refresh tokens</span>
          </Button>
        </div>
      </div>
      {tokensQuery.error ? (
        <ErrorAlert error={errorMessage(tokensQuery.error)} onRetry={() => void tokensQuery.refetch()} />
      ) : tokensQuery.isLoading ? (
        <TableSkeleton />
      ) : tokens.length === 0 ? (
        <EmptyState compact title="No tokens" description="Mint a test token, or let a machine request one at runtime." />
      ) : (
        <RuledTable table={grid} virtualize hasControls={isLive} />
      )}
    </section>
  );
}

/** A revoked token has no action left. */
function isLive(token: { revoked: boolean }) {
  return !token.revoked;
}
