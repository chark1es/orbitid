import { useState } from "react";
import { Badge, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@orbitid/ui";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { type OrganizationRoleOption, roleLabel, useOrganizationRoles } from "../../lib/organizations";

export function OrganizationRoleItems({ roles }: { roles: OrganizationRoleOption[] }) {
  return roles.map((option) => (
    <SelectItem key={option.key} value={option.key} textValue={option.name || roleLabel(option.key)}>
      {option.name || roleLabel(option.key)}
      {option.organization_id == null ? <Badge variant="secondary">All organizations</Badge> : null}
    </SelectItem>
  ));
}

export function OrganizationRoleSelect({
  orgId,
  userId,
  role,
  onChanged,
}: {
  orgId: string;
  userId: string;
  role: string;
  onChanged: () => void;
}) {
  const { roles } = useOrganizationRoles(orgId);
  const [pending, setPending] = useState(false);

  async function change(nextRole: string) {
    if (nextRole === role) return;
    setPending(true);
    try {
      await api("PATCH", `/organizations/${orgId}/memberships/${userId}`, { role: nextRole });
      toast.success("Role updated");
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <Select value={role} onValueChange={(value) => void change(value)} disabled={pending}>
      <SelectTrigger size="sm" className="w-[150px]" aria-label="Membership role">
        <SelectValue>{roles.find((option) => option.key === role)?.name || roleLabel(role)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <OrganizationRoleItems roles={roles} />
      </SelectContent>
    </Select>
  );
}
