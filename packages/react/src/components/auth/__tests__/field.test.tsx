import { describe, expect, it } from "vitest";
import { screen, act } from "@testing-library/react";
import { PasswordInput } from "../_shared/password-field";
import { useAuthForm } from "../_shared/field";
import { renderAuth, setupAuth } from "./fake-auth";

function Harness({ withHint }: { withHint: boolean }) {
  const form = useAuthForm({ defaultValues: { email: "" } });
  return (
    <>
      <button type="button" onClick={() => form.setErrorMap({ onSubmit: { fields: { email: "Enter your email address" } } })}>
        fail
      </button>
      <form.AppField name="email">
        {(field) => <field.TextField label="Email" description={withHint ? "We never share it" : undefined} />}
      </form.AppField>
    </>
  );
}

describe("Field", () => {
  it("links the control to its hint and error so assistive tech announces them with the field", async () => {
    renderAuth(<Harness withHint />, setupAuth({ signedIn: false }));
    const input = screen.getByLabelText("Email");
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBe(screen.getByText("We never share it").id);

    await act(async () => {
      screen.getByRole("button", { name: "fail" }).click();
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Enter your email address");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const describedBy = (input.getAttribute("aria-describedby") ?? "").split(" ");
    expect(describedBy).toContain(alert.id);
    expect(describedBy).toContain(screen.getByText("We never share it").id);
  });
});

it("lets a keyboard user focus and activate the password visibility control", () => {
  renderAuth(<PasswordInput id="password" value="secret" onChange={() => undefined} />, setupAuth({ signedIn: false }));
  const toggle = screen.getByRole("button", { name: /show password/i });
  expect(toggle.tabIndex).toBe(0);
  act(() => { toggle.focus(); toggle.click(); });
  expect(document.activeElement).toBe(toggle);
  expect(document.getElementById("password")?.getAttribute("type")).toBe("text");
});

function Marked({ required }: { required: boolean }) {
  const form = useAuthForm({ defaultValues: { email: "" } });
  return (
    <form.AppField name="email">
      {(field) => <field.TextField label="Email" required={required} />}
    </form.AppField>
  );
}

it("marks only optional fields, with a quiet \"Optional\" instead of an asterisk on required ones", () => {
  const { unmount } = renderAuth(<Marked required={false} />, setupAuth({ signedIn: false }));
  expect(screen.getByText("Optional")).toBeTruthy();
  expect(screen.getByLabelText("Email")).toBeTruthy();
  unmount();
  renderAuth(<Marked required />, setupAuth({ signedIn: false }));
  expect(screen.queryByText("Optional")).toBeNull();
  expect(screen.queryByText("*")).toBeNull();
});
