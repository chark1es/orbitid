import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { OwnerSetup } from "./owner-setup";

const setupOwner = vi.hoisted(() => vi.fn());
vi.mock("../../lib/auth", () => ({ useAuth: () => ({ setupOwner }) }));

beforeEach(() => { setupOwner.mockReset(); });

it("validates only on submit and keeps the error linked to the email until the next attempt", async () => {
  render(<OwnerSetup onDone={vi.fn()} />);
  const email = screen.getByLabelText<HTMLInputElement>("Email address");
  fireEvent.blur(email);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(email.getAttribute("aria-invalid")).toBe("false");
  fireEvent.submit(email.form!);
  expect(await screen.findByText("Enter the email address you will sign in with.")).toBeTruthy();
  expect(email.getAttribute("aria-invalid")).toBe("true");
  expect(email.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);

  fireEvent.change(email, { target: { value: "ada@example.com" } });
  expect(screen.getByText("Enter the email address you will sign in with.")).toBeTruthy();
  fireEvent.submit(email.form!);
  expect(await screen.findByText("Choose a password for the owner account.")).toBeTruthy();
  expect(setupOwner).not.toHaveBeenCalled();
});

it("keeps credentials on failure, blocks another click while pending and clears the password on success", async () => {
  const done = vi.fn();
  let finish!: () => void;
  setupOwner.mockRejectedValueOnce(new Error("Please retry"))
    .mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  render(<OwnerSetup onDone={done} />);
  const password = screen.getByLabelText<HTMLInputElement>("Password");
  fireEvent.change(screen.getByLabelText("First name"), { target: { value: " Ada " } });
  fireEvent.change(screen.getByLabelText("Last name"), { target: { value: " " } });
  fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "ada@example.com" } });
  fireEvent.change(password, { target: { value: " secret " } });
  fireEvent.submit(password.form!);
  expect(await screen.findByText("Please retry")).toBeTruthy();
  expect(password.value).toBe(" secret ");
  expect(done).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show password" }));
  expect(password.type).toBe("text");
  expect(screen.getByRole("button", { name: "Hide password" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.submit(password.form!);
  const pending = await screen.findByRole("button", { name: "Creating the owner" });
  expect(pending.hasAttribute("disabled")).toBe(true);
  fireEvent.click(pending);
  await waitFor(() => expect(setupOwner).toHaveBeenCalledTimes(2));
  expect(setupOwner).toHaveBeenLastCalledWith({
    first_name: "Ada", last_name: undefined, email_address: "ada@example.com", password: " secret ",
  });
  finish();
  await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
  expect(password.value).toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("uses a password filled without a change event and accepts a single native submission", async () => {
  const done = vi.fn();
  render(<OwnerSetup onDone={done} />);
  const password = screen.getByLabelText<HTMLInputElement>("Password");
  fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "ada@example.com" } });
  password.value = "from a password manager";
  fireEvent.submit(password.form!);
  fireEvent.submit(password.form!);
  await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
  expect(setupOwner).toHaveBeenCalledExactlyOnceWith({
    email_address: "ada@example.com", password: "from a password manager",
    first_name: undefined, last_name: undefined,
  });
  expect(password.value).toBe("");
});
