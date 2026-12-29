-- Existing definitions have no recorded owner. Keep them available everywhere
-- until an operator explicitly restricts them. Deleting an organization must
-- never turn its private roles into shared ones.
ALTER TABLE roles
    ADD COLUMN organization_id text REFERENCES organizations(id) ON DELETE CASCADE,
    ADD CONSTRAINT roles_organization_scope CHECK (
        organization_id IS NULL OR
        (key LIKE 'org:%' AND NOT is_system AND NOT is_creator_eligible)
    );

CREATE INDEX roles_organization_idx ON roles (organization_id)
    WHERE organization_id IS NOT NULL;
