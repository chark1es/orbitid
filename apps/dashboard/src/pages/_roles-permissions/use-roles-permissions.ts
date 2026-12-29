import { useRecordForm } from "../../lib/form";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PaginatedList, PermissionJSON, RoleJSON } from "@orbitid/shared";
import { toast } from "sonner";
import { useAllOrganizations } from "../../lib/app-ownership";
import { useShowOrganizations } from "../../lib/features";
import { api, apiAllPages, useApi } from "../../lib/api";
import { useInstance } from "../../lib/instance";
import { unwrapList } from "../_config/data";
import { errorMessage, permissionFeature, permissionKeyError, roleKeyError } from "../_config/settings";
import {
  type RoleForm,
  type PermissionForm,
  EMPTY_ROLE,
  EMPTY_PERMISSION,
  rolePermissionKeys,
} from "./model";

export function useRolesPermissions() {
  const showOrganizations = useShowOrganizations();
  const [selectedScope, setScope] = useState<"app" | "org">("app");
  const scope = showOrganizations ? selectedScope : "app";
  const prefix = `${scope}:`;
  const client = useQueryClient();
  const [organizationFilter, setOrganizationFilter] = useState("");
  const organizationsQuery = useAllOrganizations(scope === "org");
  const organizations = organizationsQuery.organizations;
  const rolesPath = `/roles?query=${encodeURIComponent(prefix)}&order_by=key`;
  const rolesQuery = useApi<PaginatedList<RoleJSON>>(["roles", scope], rolesPath, {
    queryFn: ({ signal }) => apiAllPages<RoleJSON>(rolesPath, { signal }),
  });
  const refreshRoles = () => Promise.all([
    client.invalidateQueries({ queryKey: ["roles"] }),
    client.invalidateQueries({ queryKey: ["org-roles"] }),
  ]);
  const permissionsQuery = useApi<PaginatedList<PermissionJSON>>(["permissions", scope], `/permissions?limit=100&query=${encodeURIComponent(prefix)}`);
  const catalog = unwrapList<RoleJSON>(rolesQuery.data).filter((role) => role.key.startsWith(prefix));
  const roles = scope === "org" && organizationFilter
    ? catalog.filter((role) => role.organization_id == null || role.organization_id === organizationFilter)
    : catalog;
  const instance = useInstance();
  // The role new users hold in this scope: the instance default (`roles.defaultRole`, may be none) or the
  // organization member default (`organizations.defaultRole`).
  const defaultRoleKey = scope === "app" ? instance.data?.roles?.defaultRole ?? null : instance.data?.organizations?.defaultRole ?? null;
  const permissions = unwrapList<PermissionJSON>(permissionsQuery.data).filter((permission) => permission.key.startsWith(prefix));
  const [roleOpen, setRoleOpen] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const [deleteRole, setDeleteRole] = useState<RoleJSON | null>(null);
  const [deletePermission, setDeletePermission] = useState<PermissionJSON | null>(null);
  const [deleting, setDeleting] = useState(false);

  const roleGroups = permissions.reduce<Record<string, PermissionJSON[]>>((groups, permission) => {
    const feature = permissionFeature(permission.key);
    (groups[feature] ??= []).push(permission);
    return groups;
  }, {});

  const openCreateRole = () => {
    roleEditor.reset({ ...EMPTY_ROLE, key: prefix, organizationId: organizationFilter || undefined });
    setRoleOpen(true);
  };
  const openEditRole = (role: RoleJSON) => {
    roleEditor.reset({
      id: role.id,
      organizationId: role.organization_id ?? null,
      initialOrganizationId: role.organization_id ?? null,
      key: role.key,
      name: role.name,
      description: role.description ?? "",
      creatorEligible: role.is_creator_eligible,
      permissionKeys: rolePermissionKeys(role),
    });
    setRoleOpen(true);
  };
  const openCreatePermission = () => {
    permissionEditor.reset({ ...EMPTY_PERMISSION, key: prefix });
    setPermissionOpen(true);
  };
  const openEditPermission = (permission: PermissionJSON) => {
    permissionEditor.reset({ id: permission.id, key: permission.key, name: permission.name, description: permission.description ?? "" });
    setPermissionOpen(true);
  };

  function validateRole(roleForm: RoleForm) {
    const roleErrors: string[] = [];
    // Existing keys are immutable and may use additional segments accepted by the API.
    const keyError = roleForm.id ? null : roleKeyError(roleForm.key);
    if (keyError) roleErrors.push(keyError);
    if (!roleForm.key.startsWith(prefix)) roleErrors.push(`Use a ${prefix} key for this scope.`);
    if (!roleForm.name.trim()) roleErrors.push("Role name is required.");
    if (scope === "org" && roleForm.organizationId === undefined) roleErrors.push("Choose where this role is available.");
    if (catalog.some((role) => role.key === roleForm.key.trim() && role.id !== roleForm.id)) roleErrors.push("A role with this key already exists.");
    return { roleErrors, keyError };
  }

  const roleEditor = useRecordForm({
    defaultValues: EMPTY_ROLE,
    validate: (roleForm) => validateRole(roleForm).roleErrors,
    onSubmit: saveRole,
  });
  const { roleErrors, keyError } = validateRole(roleEditor.values);

  function validatePermission(permissionForm: PermissionForm) {
    const permissionErrors: string[] = [];
    const permissionError = permissionKeyError(permissionForm.key);
    if (permissionError) permissionErrors.push(permissionError);
    if (!permissionForm.key.startsWith(prefix)) permissionErrors.push(`Use a ${prefix} key for this scope.`);
    if (!permissionForm.name.trim()) permissionErrors.push("Permission name is required.");
    if (permissions.some((permission) => permission.key === permissionForm.key.trim() && permission.id !== permissionForm.id))
      permissionErrors.push("A permission with this key already exists.");
    return { permissionErrors, permissionError };
  }

  const permissionEditor = useRecordForm({
    defaultValues: EMPTY_PERMISSION,
    validate: (permissionForm) => validatePermission(permissionForm).permissionErrors,
    onSubmit: savePermission,
  });
  const { permissionErrors, permissionError } = validatePermission(permissionEditor.values);

  async function saveRole(roleForm: RoleForm) {
    try {
      const body = {
        key: roleForm.key.trim(),
        name: roleForm.name.trim(),
        description: roleForm.description.trim(),
        // A stale edit of the name or permissions must not re-share a role.
        organization_id: scope === "org" && roleForm.organizationId !== roleForm.initialOrganizationId
          ? roleForm.organizationId
          : undefined,
        is_creator_eligible: scope === "org" && roleForm.organizationId === null && roleForm.creatorEligible,
        permissions: roleForm.permissionKeys,
      };
      await api(roleForm.id ? "PATCH" : "POST", roleForm.id ? `/roles/${roleForm.id}` : "/roles", body);
      await refreshRoles();
      toast.success(roleForm.id ? "Role updated" : "Role created");
      setRoleOpen(false);
    } catch (error) {
      toast.error("Could not save role", { description: errorMessage(error) });
    }
  }

  async function savePermission(permissionForm: PermissionForm) {
    try {
      const body = { key: permissionForm.key.trim(), name: permissionForm.name.trim(), description: permissionForm.description.trim() };
      await api(permissionForm.id ? "PATCH" : "POST", permissionForm.id ? `/permissions/${permissionForm.id}` : "/permissions", body);
      await Promise.all([permissionsQuery.refetch(), rolesQuery.refetch()]);
      toast.success(permissionForm.id ? "Permission updated" : "Permission created");
      setPermissionOpen(false);
    } catch (error) {
      toast.error("Could not save permission", { description: errorMessage(error) });
    }
  }

  const confirmDelete = async () => {
    if (!deleteRole && !deletePermission) return;
    setDeleting(true);
    try {
      if (deleteRole) {
        await api("DELETE", `/roles/${deleteRole.id}`);
        await refreshRoles();
        toast.success("Role deleted");
        setDeleteRole(null);
      } else if (deletePermission) {
        await api("DELETE", `/permissions/${deletePermission.id}`);
        await permissionsQuery.refetch();
        await rolesQuery.refetch();
        toast.success("Permission deleted");
        setDeletePermission(null);
      }
    } catch (error) {
      toast.error("Could not delete", { description: errorMessage(error) });
    } finally {
      setDeleting(false);
    }
  };

  const togglePermission = (key: string, checked: boolean) => {
    roleEditor.setFieldValue("permissionKeys", (current) => checked ? [...current, key] : current.filter((value) => value !== key));
  };

  return {
    setScope,
    roleOpen,
    setRoleOpen,
    roleEditor,
    permissionOpen,
    setPermissionOpen,
    permissionEditor,
    deleteRole,
    setDeleteRole,
    deletePermission,
    setDeletePermission,
    deleting,
    showOrganizations,
    scope,
    prefix,
    rolesQuery,
    organizations,
    organizationsQuery,
    organizationFilter,
    setOrganizationFilter,
    permissionsQuery,
    roles,
    permissions,
    roleGroups,
    defaultRoleKey,
    instanceLoading: instance.isLoading,
    openCreateRole,
    openEditRole,
    openCreatePermission,
    openEditPermission,
    roleErrors,
    keyError,
    permissionErrors,
    permissionError,
    confirmDelete,
    togglePermission,
  };
}

export type RolesPermissionsController = ReturnType<typeof useRolesPermissions>;
