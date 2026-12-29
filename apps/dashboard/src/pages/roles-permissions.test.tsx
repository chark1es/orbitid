import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { PermissionJSON, RoleJSON } from "@orbitid/shared";
import Page from "./roles-permissions";
import { instanceBody, mockApi, renderPage } from "./_config/__tests__/harness";

const permission = (key: string): PermissionJSON => ({ object: "permission", id: key, key, name: key.toUpperCase(), description: "", scope: key.startsWith("app:") ? "instance" : "organization", type: "user", created_at: 0, updated_at: 0 });
const role = (key: string): RoleJSON => ({ object: "role", id: key, key, name: key.toUpperCase(), description: "", scope: key.startsWith("app:") ? "instance" : "organization", is_system: false, is_creator_eligible: false, permissions: [], created_at: 0, updated_at: 0 });
function setup(organizations: boolean) {
  return mockApi({ instance: instanceBody((settings) => { settings.organizations.enabled = organizations; }), handle: (call) => {
    if (call.method !== "GET") return;
    if (call.url.includes("/v1/roles")) return Response.json({ data: [role("app:support"), role("org:auditor")], total_count: 2 });
    if (call.url.includes("/v1/permissions")) return Response.json({ data: [permission("app:reports:read"), permission("org:reports:read")], total_count: 2 });
  } });
}

describe("role scopes", () => {
  it("creates an instance role while organizations are off and excludes organization permissions", async () => {
    const calls = setup(false);
    renderPage(<Page />);
    await screen.findByText("app:support");
    expect(screen.queryByText("org:auditor")).toBeNull();
    expect(screen.queryByRole("option", { name: "Organization" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Role" }));
    fireEvent.change(screen.getByLabelText(/Name/, { selector: "input" }), { target: { value: "Reviewer" } });
    // A fresh form is not an error state; the button stays live so the attempt can reveal the list.
    expect(screen.queryByText("Fix these before saving")).toBeNull();
    expect(screen.getByRole("button", { name: "Create role" }).hasAttribute("disabled")).toBe(false);
    fireEvent.change(screen.getByLabelText(/Role key/), { target: { value: "app:reviewer" } });
    expect(screen.queryByLabelText("Creator eligible")).toBeNull();
    expect(screen.queryByText("org:reports:read")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create role" }));
    await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({ key: "app:reviewer", is_creator_eligible: false }));
  });

  it("filters by organization, marks shared roles and scopes creation to the selected organization", async () => {
    const calls = mockApi({
      instance: instanceBody((settings) => { settings.organizations.enabled = true; }),
      handle: (call) => {
        if (call.method !== "GET") return;
        if (call.url.includes("/v1/organizations?")) return Response.json({ data: [
          { id: "org_a", name: "Alpha" }, { id: "org_b", name: "Beta" },
        ] });
        if (call.url.includes("/v1/roles?")) return Response.json({ data: [
          role("org:shared"),
          { ...role("org:editor"), organization_id: "org_a" },
          { ...role("org:reviewer"), organization_id: "org_b" },
        ] });
      },
    });
    renderPage(<Page />);
    await screen.findByRole("option", { name: "Organization" });
    fireEvent.change(screen.getByLabelText("Role scope"), { target: { value: "org" } });
    await screen.findByRole("option", { name: "Alpha (org_a)" });
    expect(await screen.findByText("org:reviewer")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Filter roles by organization"), { target: { value: "org_a" } });
    expect(screen.queryByText("org:reviewer")).toBeNull();
    expect(screen.getByText("org:editor")).toBeTruthy();
    expect(screen.getByText("All organizations")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Role" }));
    expect((screen.getByLabelText(/Available in/) as HTMLSelectElement).value).toBe("org_a");
    fireEvent.change(screen.getByLabelText(/Role key/), { target: { value: "org:billing" } });
    fireEvent.change(screen.getByLabelText(/Name/, { selector: "input" }), { target: { value: "Billing" } });
    fireEvent.click(screen.getByRole("button", { name: "Create role" }));
    await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({
      key: "org:billing", organization_id: "org_a", is_creator_eligible: false,
    }));
  });

  it("can restrict a previously shared role even when its immutable key has multiple segments", async () => {
    const calls = mockApi({
      instance: instanceBody((settings) => { settings.organizations.enabled = true; }),
      handle: (call) => {
        if (call.method !== "GET") return;
        if (call.url.includes("/v1/organizations?")) return Response.json({ data: [{ id: "org_a", name: "Alpha" }] });
        if (call.url.includes("/v1/roles?")) return Response.json({ data: [role("org:reports:read")] });
      },
    });
    renderPage(<Page />);
    await screen.findByRole("option", { name: "Organization" });
    fireEvent.change(screen.getByLabelText("Role scope"), { target: { value: "org" } });
    fireEvent.click(await screen.findByRole("button", { name: "Edit ORG:REPORTS:READ" }));
    const available = screen.getByLabelText(/Available in/) as HTMLSelectElement;
    expect(available.value).toBe("all");
    fireEvent.change(available, { target: { value: "org_a" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.find((call) => call.method === "PATCH")?.body).toMatchObject({
      organization_id: "org_a",
    }));
  });

  it("requires an explicit choice before a new role can be shared", async () => {
    const calls = setup(true);
    renderPage(<Page />);
    await screen.findByRole("option", { name: "Organization" });
    fireEvent.change(screen.getByLabelText("Role scope"), { target: { value: "org" } });
    await screen.findByText("org:auditor");
    fireEvent.click(screen.getByRole("button", { name: "Role" }));
    fireEvent.change(screen.getByLabelText(/Role key/), { target: { value: "org:viewer" } });
    fireEvent.change(screen.getByLabelText(/Name/, { selector: "input" }), { target: { value: "Viewer" } });
    fireEvent.click(screen.getByRole("button", { name: "Create role" }));
    expect(await screen.findByText("Choose where this role is available.")).toBeTruthy();
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    fireEvent.change(screen.getByLabelText(/Available in/), { target: { value: "all" } });
    fireEvent.click(screen.getByRole("button", { name: "Create role" }));
    await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({
      key: "org:viewer", organization_id: null,
    }));
  });

  it("shows organization roles only when that scope is selected and enabled", async () => {
    setup(true);
    renderPage(<Page />);
    await screen.findByRole("option", { name: "Organization" });
    fireEvent.change(screen.getByLabelText("Role scope"), { target: { value: "org" } });
    expect(await screen.findByText("org:auditor")).toBeTruthy();
    expect(screen.queryByText("app:support")).toBeNull();
  });
});

describe("instance default role", () => {
  function setupDefault(defaultRole: string | null) {
    return mockApi({ instance: instanceBody((settings) => { settings.roles.defaultRole = defaultRole; }), handle: (call) => {
      if (call.method === "PATCH" && call.url.includes("/v1/instance")) {
        return Response.json(instanceBody((settings) => { settings.roles.defaultRole = (call.body?.roles as { defaultRole: string | null }).defaultRole; }));
      }
      if (call.method !== "GET") return;
      if (call.url.includes("/v1/roles")) return Response.json({ data: [role("app:support"), role("app:member"), { ...role("app:sys_admin"), is_system: true }], total_count: 3 });
      if (call.url.includes("/v1/permissions")) return Response.json({ data: [], total_count: 0 });
    } });
  }

  it("marks the default role, keeps it from being deleted, and never offers a system role as the default", async () => {
    setupDefault("app:member");
    renderPage(<Page />);
    await screen.findByText("app:support");
    expect(await screen.findByText("Default")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete APP:MEMBER" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Delete APP:SUPPORT" }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Save default" }).hasAttribute("disabled")).toBe(true);
    const { defaultRoleOptions } = await import("./_roles-permissions/default-role-field");
    expect(defaultRoleOptions([role("app:support"), role("app:sys_admin"), role("org:auditor")]).map((item) => item.key)).toEqual(["app:support"]);
  });

  it("saves a new default through the instance settings", async () => {
    const calls = setupDefault(null);
    renderPage(<Page />);
    await screen.findByText("app:support");
    expect(screen.queryByText("Default")).toBeNull();
    const trigger = screen.getByLabelText("Default role");
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /app:support/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save default" }));
    await waitFor(() => expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ roles: { defaultRole: "app:support" } }));
    expect(await screen.findByText("Default")).toBeTruthy();
  });
});
