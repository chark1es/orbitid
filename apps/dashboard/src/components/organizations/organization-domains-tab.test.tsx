import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OrganizationDomainJSON, OrganizationJSON } from "@orbitid/shared";
import { mockApi } from "../../pages/_config/__tests__/harness";
import { VerifyDomainDialog } from "./_domains/verify-domain-dialog";
import { AddDomainDialog } from "./organization-domains-tab";
import { EnrollmentModeSelect } from "./_domains/enrollment-mode-select";

const ORG = { id: "org_1", name: "Acme" } as OrganizationJSON;
const DOMAIN = {
  id: "orgdom_1",
  name: "example.com",
  enrollment_mode: "manual_invitation",
} as OrganizationDomainJSON;

describe("organization domain enrollment select", () => {
  it("fills the dialog row instead of leaving a 190px stub", () => {
    render(<AddDomainDialog org={ORG} open onOpenChange={() => {}} onAdded={() => {}} />);
    const trigger = screen.getByLabelText("Enrollment mode");
    expect(trigger.className).toContain("w-full");
  });

  it("keeps a sensible fixed cap inline in the domains table", () => {
    render(
      <EnrollmentModeSelect
        orgId={ORG.id}
        domain={DOMAIN}
        onChanged={() => {}}
      />,
    );
    const trigger = screen.getByLabelText(/Enrollment mode for example.com/);
    expect(trigger.className).toContain("w-full");
    expect(trigger.className).toContain("max-w-[190px]");
  });
});

it("keeps an unsent domain when the dialog is cancelled and clears it once added", async () => {
  mockApi();
  const dialog = (open: boolean) => <AddDomainDialog org={ORG} open={open} onOpenChange={() => {}} onAdded={() => {}} />;
  const { rerender } = render(dialog(true));
  const field = () => screen.getByLabelText("Domain") as HTMLInputElement;
  fireEvent.change(field(), { target: { value: "example.com" } });
  rerender(dialog(false));
  rerender(dialog(true));
  expect(field().value).toBe("example.com");
  fireEvent.click(screen.getByRole("button", { name: "Add domain" }));
  await waitFor(() => expect(field().value).toBe(""));
});

it("checks the domain suffix, retains the code after an error and resets when the domain changes", async () => {
  const calls = mockApi({ handle: (call) => {
    if (call.url.endsWith("/attempt_affiliation_verification")) {
      return Response.json({ errors: [{ long_message: "Incorrect code" }] }, { status: 422 });
    }
  } });
  const dialog = (domain: OrganizationDomainJSON) =>
    <VerifyDomainDialog org={ORG} domain={domain} onOpenChange={() => {}} onVerified={() => {}} />;
  const { rerender } = render(dialog(DOMAIN));
  const email = screen.getByLabelText("Affiliation email address");
  const send = screen.getByRole("button", { name: "Send code" }) as HTMLButtonElement;
  fireEvent.change(email, { target: { value: "ada@other.example" } });
  expect(email.getAttribute("aria-invalid")).toBe("true");
  expect(send.disabled).toBe(true);
  fireEvent.change(email, { target: { value: "ada@EXAMPLE.COM" } });
  fireEvent.click(send);
  const code = await screen.findByLabelText("Verification code") as HTMLInputElement;
  expect(calls[0]?.body).toEqual({ affiliation_email_address: "ada@EXAMPLE.COM" });
  fireEvent.change(code, { target: { value: " 123456 " } });
  fireEvent.click(screen.getByRole("button", { name: "Verify domain" }));
  expect(await screen.findByText("Incorrect code")).toBeTruthy();
  expect(code.value).toBe(" 123456 ");
  expect(calls[1]?.body).toEqual({ code: "123456" });
  rerender(dialog({ ...DOMAIN, id: "orgdom_2", name: "other.example" }));
  await waitFor(() => expect((screen.getByLabelText("Affiliation email address") as HTMLInputElement).value).toBe(""));
  expect(screen.queryByRole("alert")).toBeNull();
});
