import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PK } from "../../../__tests__/helpers";
import { OrbitIDProvider } from "../../../provider/OrbitIDProvider";
import { SignIn, SignUp, Waitlist } from "../index";
import { authEnvironment, makeSignIn, makeSignUp, renderAuth, setupAuth, transferableSignIn } from "./fake-auth";

it("validates only on submit and clears just the edited field until the next submit", async () => {
  const environment = authEnvironment();
  environment.userSettings.attributes.firstName!.required = true;
  const harness = setupAuth({ signedIn: false, environment });
  const signUp = makeSignUp(harness.instance);
  renderAuth(<SignUp routing="virtual" initialValues={{ password: "A-long-password1" }} />, harness);
  const first = screen.getByLabelText("First name");
  const email = screen.getByLabelText("Email address");
  const button = screen.getByRole("button", { name: "Create account" });
  fireEvent.change(first, { target: { value: " " } });
  fireEvent.blur(first);
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(button);
  await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
  expect(screen.getAllByRole("alert")[0]?.textContent).toBe("This field is required.");
  fireEvent.blur(first);
  expect(first.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(first, { target: { value: "  " } });
  await waitFor(() => expect(first.hasAttribute("aria-invalid")).toBe(false));
  expect(email.getAttribute("aria-invalid")).toBe("true");
  fireEvent.click(button);
  await waitFor(() => expect(first.getAttribute("aria-invalid")).toBe("true"));
  expect(signUp.create).not.toHaveBeenCalled();
});

it("gates field validation on consent and clears consent errors on toggle", async () => {
  const environment = authEnvironment();
  environment.authConfig.legalConsentRequired = true;
  const harness = setupAuth({ signedIn: false, environment });
  makeSignUp(harness.instance);
  renderAuth(<SignUp routing="virtual" />, harness);
  const consent = screen.getByRole("checkbox");
  const submit = screen.getByRole("button", { name: "Create account" });
  fireEvent.click(submit);
  expect((await screen.findByRole("alert")).id).toBe(consent.getAttribute("aria-describedby"));
  expect(screen.getByLabelText("Email address").hasAttribute("aria-invalid")).toBe(false);
  fireEvent.click(consent);
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(submit);
  await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "s" } });
  expect(screen.getByRole("alert").textContent).toBe("This field is required.");
});

it("prefills transfer details and keeps mounted defaults and edits when initialValues change", () => {
  const harness = setupAuth({ signedIn: false });
  makeSignUp(harness.instance);
  const view = (firstName: string) => (
    <OrbitIDProvider publishableKey={PK} orbit={harness.instance}>
      <SignUp routing="virtual" initialValues={{ firstName }} />
    </OrbitIDProvider>
  );
  const original = window.location.href;
  harness.instance.client!.signIn = transferableSignIn(harness.instance);
  window.history.pushState({}, "", "/sign-up?transfer=1&identifier=ada%40example.org&__orbit_attempt=sia_1");
  try {
    const { rerender } = render(view("Ada"));
    const email = screen.getByLabelText<HTMLInputElement>("Email address");
    expect(email.value).toBe("ada@example.org");
    expect(screen.getByLabelText<HTMLInputElement>("First name").value).toBe("Ada");
    rerender(view("Grace"));
    expect(screen.getByLabelText<HTMLInputElement>("First name").value).toBe("Ada");
    fireEvent.change(email, { target: { value: "new@example.org" } });
    rerender(view("Mae"));
    expect(email.value).toBe("new@example.org");
  } finally {
    window.history.replaceState({}, "", original);
  }
});

it("keeps the submitted identifier across steps and supports native submit events", async () => {
  const harness = setupAuth({ signedIn: false });
  makeSignIn(harness.instance, {
    create: { status: "needs_first_factor", identifier: "grace@example.org", supportedFirstFactors: [{ strategy: "password" }] },
  });
  renderAuth(<SignIn routing="virtual" initialValues={{ identifier: "ada@example.org" }} />, harness);
  const email = screen.getByLabelText<HTMLInputElement>("Email address");
  expect(email.value).toBe("ada@example.org");
  expect(email.name).toBe("identifier");
  expect(email.autocomplete).toMatch(/^username/);
  expect(email.type).toBe("email");
  fireEvent.change(email, { target: { value: "grace@example.org" } });
  expect(fireEvent.submit(email.form!)).toBe(false);
  const password = await screen.findByLabelText<HTMLInputElement>("Password");
  expect(password.name).toBe("password");
  expect(password.type).toBe("password");
  expect(password.autocomplete).toBe("current-password");
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect((await screen.findByLabelText<HTMLInputElement>("Email address")).value).toBe("grace@example.org");
});

it("shows server failures until retry and locks the form during a request", async () => {
  const harness = setupAuth({ signedIn: false });
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const create = vi.fn().mockRejectedValueOnce({ code: "form_identifier_not_found" }).mockReturnValue(pending);
  harness.instance.waitlist = { create };
  renderAuth(<Waitlist />, harness);
  const email = screen.getByLabelText<HTMLInputElement>("Email address");
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Join waitlist" });
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toBe("Couldn't find your account.");
  expect(create).toHaveBeenCalledWith({ emailAddress: "" });
  fireEvent.change(email, { target: { value: "ada@example.org" } });
  expect(screen.getByRole("alert")).toBeTruthy();
  fireEvent.click(button);
  await waitFor(() => expect(button.disabled).toBe(true));
  expect(email.disabled).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(button);
  await act(async () => finish());
  expect(create).toHaveBeenCalledTimes(2);
  expect(await screen.findByText("You're on the list")).toBeTruthy();
});

it("submits a password filled before hydration", async () => {
  const harness = setupAuth({ signedIn: false });
  const signIn = makeSignIn(harness.instance);
  Object.assign(signIn, { status: "needs_first_factor", supportedFirstFactors: [{ strategy: "password" }] });
  Object.assign(harness.instance.client!, { signIn });
  const ui = (
    <OrbitIDProvider publishableKey={PK} orbit={harness.instance}>
      <SignIn routing="virtual" />
    </OrbitIDProvider>
  );
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(ui);
  const password = container.querySelector<HTMLInputElement>('input[name="password"]')!;
  password.value = "autofilled password";
  render(ui, { container, hydrate: true });
  expect(password.value).toBe("autofilled password");
  fireEvent.submit(password.form!);
  await waitFor(() => expect(signIn.attemptFirstFactor).toHaveBeenCalledWith({
    strategy: "password", password: "autofilled password",
  }));
});

it("focuses the first invalid control in document order", async () => {
  const environment = authEnvironment();
  environment.userSettings.attributes.firstName!.required = true;
  const harness = setupAuth({ signedIn: false, environment });
  makeSignUp(harness.instance);
  renderAuth(<SignUp routing="virtual" />, harness);
  const button = screen.getByRole("button", { name: "Create account" });
  button.focus();
  fireEvent.click(button);
  const first = screen.getByLabelText("First name");
  await waitFor(() => expect(first.getAttribute("aria-invalid")).toBe("true"));
  await waitFor(() => expect(document.activeElement === first).toBe(true));
});

it("keeps named values out of the URL on native submission before hydration", () => {
  const harness = setupAuth({ signedIn: false });
  makeSignIn(harness.instance);
  const markup = renderToString(
    <OrbitIDProvider publishableKey={PK} orbit={harness.instance}>
      <SignIn routing="virtual" />
    </OrbitIDProvider>,
  );
  const container = document.createElement("div");
  container.innerHTML = markup;
  expect(container.querySelector("form")?.method).toBe("post");
});

it("adopts an email filled before hydration and ignores duplicate submissions before rerender", async () => {
  const harness = setupAuth({ signedIn: false });
  const create = vi.fn(async () => ({}));
  harness.instance.waitlist = { create };
  const ui = (
    <OrbitIDProvider publishableKey={PK} orbit={harness.instance}>
      <Waitlist />
    </OrbitIDProvider>
  );
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(ui);
  const email = container.querySelector<HTMLInputElement>('input[name="emailAddress"]')!;
  email.value = "before@example.org";
  render(ui, { container, hydrate: true });
  expect(email.value).toBe("before@example.org");
  act(() => {
    fireEvent.submit(email.form!);
    fireEvent.submit(email.form!);
  });
  expect(await screen.findByText("You're on the list")).toBeTruthy();
  expect(create).toHaveBeenCalledExactlyOnceWith({ emailAddress: "before@example.org" });
});

it("checks a nonempty continuation password on submit and sends trimmed missing fields", async () => {
  const harness = setupAuth({ signedIn: false });
  const signUp = makeSignUp(harness.instance);
  const update = vi.fn(async () => signUp);
  Object.assign(signUp, { missingFields: ["first_name", "password"], firstName: "Ada", update });
  Object.assign(harness.instance.client!, { signUp });
  renderAuth(<SignUp routing="virtual" />, harness);
  const first = screen.getByLabelText<HTMLInputElement>("First name");
  expect(first.value).toBe("Ada");
  const password = screen.getByLabelText<HTMLInputElement>("Password");
  expect(password.autocomplete).toBe("new-password");
  fireEvent.change(password, { target: { value: "abc" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.submit(password.form!);
  expect((await screen.findByRole("alert")).textContent).toMatch(/^Password must be between/);
  expect(update).not.toHaveBeenCalled();
  fireEvent.change(password, { target: { value: " Another-password1 " } });
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  fireEvent.change(first, { target: { value: " Grace " } });
  fireEvent.submit(first.form!);
  await waitFor(() => expect(update).toHaveBeenCalledWith({ firstName: "Grace", password: "Another-password1" }));
});

it.each(["", "/enterprise-sso", "/forgot-password"])("validates the email on %s and keeps the error on blur", async (slug) => {
  const original = window.location.href;
  window.history.pushState({}, "", `/sign-in${slug}`);
  try {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance);
    renderAuth(<SignIn routing="path" path="/sign-in" initialValues={{ emailAddress: "ada@example.org" }} />, harness);
    const email = screen.getByLabelText<HTMLInputElement>("Email address");
    expect(email.value).toBe("ada@example.org");
    expect(email.name).toBe(slug ? "email" : "identifier");
    fireEvent.change(email, { target: { value: "" } });
    fireEvent.blur(email);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.submit(email.form!);
    expect((await screen.findByRole("alert")).textContent).toBe("This field is required.");
    fireEvent.blur(email);
    expect(email.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(email, { target: { value: "grace@example.org" } });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(signIn.create).not.toHaveBeenCalled();
    expect(signIn.authenticateWithRedirect).not.toHaveBeenCalled();
  } finally {
    window.history.replaceState({}, "", original);
  }
});

it("submits the full international number while editing only the national number", async () => {
  const environment = authEnvironment();
  environment.userSettings.attributes.phoneNumber = {
    ...environment.userSettings.attributes.emailAddress!,
    verifications: ["phone_code"],
  };
  const harness = setupAuth({ signedIn: false, environment });
  const signUp = makeSignUp(harness.instance);
  const initialValues = { emailAddress: "ada@example.org", phoneNumber: "+441234", password: "Ada-Password1" };
  renderAuth(<SignUp routing="virtual" initialValues={initialValues} />, harness);
  const phone = screen.getByLabelText<HTMLInputElement>("Phone number", { selector: "input" });
  expect(phone.name).toBe("phoneNumber");
  expect(phone.autocomplete).toBe("tel-national");
  expect(phone.value).toBe("1234");
  fireEvent.change(phone, { target: { value: "" } });
  fireEvent.submit(phone.form!);
  expect((await screen.findByRole("alert")).textContent).toBe("This field is required.");
  expect(phone.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(phone, { target: { value: "567 890" } });
  fireEvent.submit(phone.form!);
  await waitFor(() => expect(signUp.create).toHaveBeenCalledWith(expect.objectContaining({ phoneNumber: "+44567890" })));
});

it("retains an existing password warning if consent is revoked before resubmission", async () => {
  const environment = authEnvironment();
  environment.authConfig.legalConsentRequired = true;
  const harness = setupAuth({ signedIn: false, environment });
  makeSignUp(harness.instance);
  renderAuth(<SignUp routing="virtual" initialValues={{ emailAddress: "ada@example.org" }} />, harness);
  const consent = screen.getByRole("checkbox");
  const submit = screen.getByRole("button", { name: "Create account" });
  fireEvent.click(consent);
  fireEvent.click(submit);
  expect((await screen.findByRole("alert")).textContent).toMatch(/^Password must be between/);
  fireEvent.click(consent);
  fireEvent.click(submit);
  await screen.findByText("This field is required.");
  expect(screen.getAllByRole("alert")).toHaveLength(2);
});

it("reads a password manager edit even if it sends no input event", async () => {
  const harness = setupAuth({ signedIn: false });
  const signIn = makeSignIn(harness.instance);
  Object.assign(signIn, { status: "needs_first_factor", supportedFirstFactors: [{ strategy: "password" }] });
  Object.assign(harness.instance.client!, { signIn });
  renderAuth(<SignIn routing="virtual" />, harness);
  const password = screen.getByLabelText<HTMLInputElement>("Password");
  password.value = "silent password fill";
  fireEvent.submit(password.form!);
  await waitFor(() => expect(signIn.attemptFirstFactor).toHaveBeenCalledWith({
    strategy: "password", password: "silent password fill",
  }));
});
