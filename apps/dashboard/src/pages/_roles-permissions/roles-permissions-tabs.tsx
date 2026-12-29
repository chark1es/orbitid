import { useDataTable, useRowAction, type DataTableColumn } from "../../components/shared/table-model";
import { useMemo } from "react";
import type { RoleJSON } from "@orbitid/shared";
import {
  Badge,
  Button,
  TableCell,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@orbitid/ui";
import { Pencil, Trash2 } from "lucide-react";
import { formatDate, isSystemRole } from "../_config/settings";
import { EmptyState, MetaChip, RuledTable, TableSkeleton } from "../_config/ui";
import type { RolesPermissionsController } from "./use-roles-permissions";
import { rolePermissionKeys, isSystemPermission } from "./model";

export function RolesPermissionsTabs({ ctl }: { ctl: RolesPermissionsController }) {
  const {
    setDeleteRole,
    setDeletePermission,
    scope,
    rolesQuery,
    permissionsQuery,
    roles,
    permissions,
    defaultRoleKey,
  } = ctl;
  const openEditRole = useRowAction(ctl.openEditRole);
  const openEditPermission = useRowAction(ctl.openEditPermission);

  const rolesColumns = useMemo<DataTableColumn<RoleJSON>[]>(() => [
    {
      id: "role",
      header: "Role",
      cell: ({ row: { original: role } }) => (
        <TableCell>
          <div className="flex items-center gap-2">
            <div className="min-w-0">
              <p className="text-sm font-medium">{role.name}</p>
              <code className="font-data text-xs text-muted-foreground">{role.key}</code>
            </div>
            {isSystemRole(role) ? <MetaChip>System</MetaChip> : null}
            {role.key === defaultRoleKey ? <MetaChip>Default</MetaChip> : null}
          </div>
        </TableCell>
      ),
    },
    ...(scope === "org" ? [
      {
        id: "available_in",
        header: "Available in",
        cell: ({ row: { original: role } }) => (
          <TableCell>
            {role.organization_id ? (
              ctl.organizations.find((org) => org.id === role.organization_id)?.name ?? role.organization_id
            ) : (
              <Badge variant="secondary">All organizations</Badge>
            )}
          </TableCell>
        ),
      },
    ] satisfies DataTableColumn<RoleJSON>[] : []),
    {
      id: "permissions",
      header: "Permissions",
      meta: { headerClassName: "text-right" },
      cell: ({ row: { original: role } }) => (
        <TableCell className="text-right font-data text-xs">{rolePermissionKeys(role).length}</TableCell>
      ),
    },
    {
      id: "creator_eligible",
      header: "Creator eligible",
      cell: ({ row: { original: role } }) => (
        <TableCell className="text-xs text-muted-foreground">{role.is_creator_eligible ? "Yes" : "No"}</TableCell>
      ),
    },
    {
      id: "updated",
      header: "Updated",
      cell: ({ row: { original: role } }) => (
        <TableCell className="font-data text-xs text-muted-foreground">{formatDate(role.updated_at)}</TableCell>
      ),
    },
    {
      id: "actions",
      header: "Actions",
      meta: { headerClassName: "w-24 text-right" },
      cell: ({ row: { original: role } }) => (
        <TableCell>
          <div className="flex items-center justify-end gap-1">
            <Button variant="ghost" size="icon-sm" disabled={isSystemRole(role)} onClick={() => openEditRole(role)} title="Edit">
              <Pencil className="size-4" aria-hidden />
              <span className="sr-only">Edit {role.name}</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-destructive"
              disabled={isSystemRole(role) || role.key === defaultRoleKey}
              onClick={() => setDeleteRole(role)}
              title={role.key === defaultRoleKey ? "This is the default role. Choose another default before deleting it." : "Delete"}>
              <Trash2 className="size-4" aria-hidden />
              <span className="sr-only">Delete {role.name}</span>
            </Button>
          </div>
        </TableCell>
      ),
    },
  ], [scope, defaultRoleKey, ctl.organizations, openEditRole, setDeleteRole]);
  const rolesTable = useDataTable({ columns: rolesColumns, rows: roles, rowKey: (role) => role.id });

  const permissionsColumns = useMemo<DataTableColumn<(typeof permissions)[number]>[]>(() => [
    {
      id: "permission",
      header: "Permission",
      cell: ({ row: { original: permission } }) => (
        <TableCell>
          <p className="text-sm font-medium">{permission.name}</p>
          <code className="font-data text-xs text-muted-foreground">{permission.key}</code>
        </TableCell>
      ),
    },
    {
      id: "type",
      header: "Type",
      cell: ({ row: { original: permission } }) => (
        <TableCell className="text-xs text-muted-foreground">{isSystemPermission(permission) ? "System" : "Custom"}</TableCell>
      ),
    },
    {
      id: "description",
      header: "Description",
      cell: ({ row: { original: permission } }) => (
        <TableCell>
          <span className="block max-w-[34rem] truncate text-xs text-muted-foreground">{permission.description || "No description"}</span>
        </TableCell>
      ),
    },
    {
      id: "updated",
      header: "Updated",
      cell: ({ row: { original: permission } }) => (
        <TableCell className="font-data text-xs text-muted-foreground">{formatDate(permission.updated_at)}</TableCell>
      ),
    },
    {
      id: "actions",
      header: "Actions",
      meta: { headerClassName: "w-24 text-right" },
      cell: ({ row: { original: permission } }) => (
        <TableCell>
          <div className="flex items-center justify-end gap-1">
            <Button variant="ghost" size="icon-sm" disabled={isSystemPermission(permission)} onClick={() => openEditPermission(permission)} title="Edit">
              <Pencil className="size-4" aria-hidden />
              <span className="sr-only">Edit {permission.name}</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-destructive"
              disabled={isSystemPermission(permission)}
              onClick={() => setDeletePermission(permission)}
              title="Delete">
              <Trash2 className="size-4" aria-hidden />
              <span className="sr-only">Delete {permission.name}</span>
            </Button>
          </div>
        </TableCell>
      ),
    },
  ], [openEditPermission, setDeletePermission]);
  const permissionsTable = useDataTable({ columns: permissionsColumns, rows: permissions, rowKey: (permission) => permission.id });

  return (
    <Tabs defaultValue="roles">
      <TabsList>
        <TabsTrigger value="roles">Roles ({roles.length})</TabsTrigger>
        <TabsTrigger value="permissions">Permissions ({permissions.length})</TabsTrigger>
      </TabsList>

      <TabsContent value="roles" className="mt-4 space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-heading">Roles</h2>
          <p className="text-xs text-muted-foreground">{scope === "org" ? "Roles attach to organization memberships." : "Roles attach directly to users, with or without an organization."}</p>
        </div>
        {scope === "org" ? (
          <select
            aria-label="Filter roles by organization"
            className="h-[34px] max-w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={ctl.organizationFilter}
            onChange={(event) => ctl.setOrganizationFilter(event.target.value)}
          >
            <option value="">All roles</option>
            {ctl.organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.name} ({org.slug || org.id})</option>
            ))}
          </select>
        ) : null}
        {rolesQuery.isLoading ? (
          <TableSkeleton />
        ) : roles.length === 0 ? (
          <EmptyState compact title="No roles" description="The server seeds system roles at boot. Add a custom role to grant your own permissions." />
        ) : (
          <RuledTable table={rolesTable} virtualize hasControls={isEditable} />
        )}
      </TabsContent>

      <TabsContent value="permissions" className="mt-4 space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-heading">Permissions</h2>
          <p className="text-xs text-muted-foreground">The Frontend API checks these keys and exposes them on session tokens.</p>
        </div>
        {permissionsQuery.isLoading ? (
          <TableSkeleton />
        ) : permissions.length === 0 ? (
          <EmptyState compact title="No permissions" description="The server seeds system permissions at boot." />
        ) : (
          <RuledTable table={permissionsTable} />
        )}
      </TabsContent>
    </Tabs>
  );
}

/** System roles have every action disabled. */
function isEditable(role: RoleJSON) {
  return !isSystemRole(role);
}
