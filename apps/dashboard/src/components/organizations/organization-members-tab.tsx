import { useRecordForm } from "../../lib/form";
import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  SearchInput,
  Label,
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@orbitid/ui";
import { OVERLAY_WIDTH } from "../shared/overlay-sizes";
import { UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import type { OrganizationJSON, OrganizationMembershipJSON, UserJSON } from "@orbitid/shared";
import { api, useApi } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { formatDate, primaryEmail, userLabel } from "../../lib/format";
import { useDebounced } from "../../lib/hooks";
import { useOrganizationRoles } from "../../lib/organizations";
import { buildListPath } from "../../lib/query";
import { asList } from "../../lib/types";
import { DataTable, useDataTable, type DataTableColumn } from "../shared/data-table";
import { TablePagination } from "../shared/table-pagination";
import { EmptyState } from "../shared/empty-state";
import { UserAvatar } from "../shared/user-avatar";
import { ConfirmDialog } from "../shared/confirm-dialog";
import { Section } from "../shared/section";
import { OrganizationRoleItems, OrganizationRoleSelect } from "./role-select";

function AddMemberDialog({
  org,
  open,
  onOpenChange,
  onAdded,
}: {
  org: OrganizationJSON;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: () => void;
}) {
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search.trim(), 250);
  const defaults = { selected: null as UserJSON | null, role: "org:member" };
  const editor = useRecordForm({
    defaultValues: defaults,
    validate: ({ selected }) => !selected,
    onSubmit: submit,
  });
  const { values: { selected, role }, pending, reset } = editor;
  const { roles } = useOrganizationRoles(org.id);
  const users = useApi<{ data: UserJSON[] }>(
    ["member-user-search", debounced],
    `/users?query=${encodeURIComponent(debounced)}&limit=8&paginated=true`,
    { enabled: open && debounced.length >= 1 },
  );

  useEffect(() => {
    if (open) {
      reset();
      setSearch("");
    }
  }, [open, org.id, reset]);

  async function submit({ selected, role }: typeof defaults) {
    if (!selected) return;
    try {
      await api("POST", `/organizations/${org.id}/memberships`, { user_id: selected.id, role });
      toast.success(`${userLabel(selected)} added`);
      onAdded();
      onOpenChange(false);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={OVERLAY_WIDTH.form}>
        <DialogHeader>
          <DialogTitle>Add member</DialogTitle>
          <DialogDescription>Add an existing user to {org.name} with a role.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="member-search">Find user</Label>
            <SearchInput
              id="member-search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                editor.setFieldValue("selected", null);
              }}
              placeholder="Search email, username or user ID…"
            />
            {(users.data?.data?.length ?? 0) > 0 ? (
              <ul className="max-h-48 overflow-y-auto rounded-[4px] border border-border">
                {users.data?.data?.map((user) => (
                  <li key={user.id}>
                    <button
                      type="button"
                      onClick={() => editor.setFieldValue("selected", user)}
                      aria-pressed={selected?.id === user.id}
                      className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${
                        selected?.id === user.id ? "bg-accent" : ""
                      }`}
                    >
                      <UserAvatar name={userLabel(user)} imageUrl={user.image_url} size="sm" className="size-6" />
                      <span className="min-w-0 flex-1 truncate">{userLabel(user)}</span>
                      <span className="truncate text-xs text-muted-foreground">{primaryEmail(user)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : debounced && !users.isFetching ? (
              <p className="text-xs text-muted-foreground">No users found.</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label>Role</Label>
            <Select value={role} onValueChange={(value) => editor.setFieldValue("role", value)}>
              <SelectTrigger aria-label="Role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <OrganizationRoleItems roles={roles} />
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void editor.submit()} disabled={!selected || pending}>
            <UserPlus aria-hidden /> Add member
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function OrganizationMembersTab({ org, onChanged }: { org: OrganizationJSON; onChanged: () => void }) {
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search, 300);
  const [addOpen, setAddOpen] = useState(false);
  const [removing, setRemoving] = useState<OrganizationMembershipJSON | null>(null);
  const [pending, setPending] = useState(false);

  const path = buildListPath(`/organizations/${org.id}/memberships`, {
    limit,
    page,
    query: debounced,
    orderBy: "-created_at",
  });
  const memberships = useApi<unknown>(["organization-memberships", org.id, path], path);
  const rows = asList<OrganizationMembershipJSON>(memberships.data).data;
  const total = asList<OrganizationMembershipJSON>(memberships.data).total_count;

  async function remove() {
    if (!removing) return;
    setPending(true);
    try {
      await api("DELETE", `/organizations/${org.id}/memberships/${removing.public_user_data.user_id}`);
      toast.success("Member removed");
      setRemoving(null);
      await memberships.refetch();
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  const columns = useMemo<DataTableColumn<OrganizationMembershipJSON>[]>(() => [
    {
      id: "member",
      header: "Member",
      cell: ({ row: { original: membership } }) => {
        const name = [membership.public_user_data.first_name, membership.public_user_data.last_name].filter(Boolean).join(" ") || membership.public_user_data.user_id;
        return (
          <div className="flex items-center gap-2.5">
            <UserAvatar name={name} imageUrl={membership.public_user_data.image_url} size="sm" />
            <div className="min-w-0">
              <Link to="/users/$id" params={{ id: membership.public_user_data.user_id }} className="truncate text-sm font-medium hover:underline">
                {name}
              </Link>
              <p className="truncate text-[0.8125rem] text-muted-foreground">{membership.public_user_data.identifier}</p>
            </div>
          </div>
        );
      },
    },
    {
      id: "role",
      header: "Role",
      cell: ({ row: { original: membership } }) => (
        <OrganizationRoleSelect
          orgId={org.id}
          userId={membership.public_user_data.user_id}
          role={membership.role}
          onChanged={() => {
            void memberships.refetch();
            onChanged();
          }}
        />
      ),
    },
    {
      id: "joined",
      header: "Joined",
      cell: ({ row: { original: membership } }) => <span className="font-data text-xs text-muted-foreground">{formatDate(membership.created_at)}</span>,
    },
    {
      id: "permissions",
      header: "Permissions",
      meta: { headerClassName: "hidden xl:table-cell", className: "hidden xl:table-cell" },
      cell: ({ row: { original: membership } }) => (
        <span className="font-data text-xs text-muted-foreground">{membership.permissions.length} granted</span>
      ),
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      meta: { className: "w-24 text-right" },
      cell: ({ row: { original: membership } }) => (
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Remove ${membership.public_user_data.identifier}`}
          onClick={() => setRemoving(membership)}
        >
          Remove
        </Button>
      ),
    },
  ], [org.id, memberships.refetch, onChanged]);
  const grid = useDataTable({
    columns, rows, rowKey: (membership) => membership.id,
    total,
    controls: {
      page, limit, setPage,
      query: debounced,
      setLimit: (value) => {
        setLimit(value);
        setPage(1);
      },
    },
  });

  return (
    <Section
      title="Members"
      description="People who belong to this organization and the role each one holds."
      actions={
        <>
          <SearchInput
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder="Search members…"
            aria-label="Search members"
            className="w-52"
          />
          <Button onClick={() => setAddOpen(true)}>
            <UserPlus aria-hidden /> Add member
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <DataTable
          table={grid}
          isLoading={memberships.isLoading}
          error={memberships.error}
          onRetry={() => void memberships.refetch()}
          loadingRows={5}
          empty={
            <EmptyState
              icon={Users}
              title={debounced ? "No members match this search" : "No members yet"}
              description={debounced ? "Try another name or identifier." : "Add members by email once they have signed up."}
            />
          }
        />
        <TablePagination table={grid} disabled={memberships.isFetching} />
      </div>

      <AddMemberDialog
        key={org.id}
        org={org}
        open={addOpen}
        onOpenChange={setAddOpen}
        onAdded={() => {
          void memberships.refetch();
          onChanged();
        }}
      />
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title="Remove member?"
        description={
          removing
            ? `${removing.public_user_data.identifier} loses access to ${org.name}.`
            : undefined
        }
        confirmLabel="Remove member"
        destructive
        pending={pending}
        onConfirm={() => void remove()}
      />
    </Section>
  );
}
