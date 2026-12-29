import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { mockApi, renderPage } from "./_config/__tests__/harness";
import WebhooksPage from "./webhooks";

const endpoint = {
  id: "ep_1", url: "https://example.com/events", description: "Production",
  event_types: ["user.created"], disabled: false, created_at: 1_700_000_000_000,
};

describe("webhook endpoint editor", () => {
  it("validates on submit, updates errors as fields change and clears them on reopen", async () => {
    const calls = mockApi();
    renderPage(<WebhooksPage />);
    await screen.findByText("No webhook endpoints");
    const open = screen.getAllByRole("button", { name: "Add endpoint" })[0]!;
    fireEvent.click(open);
    const sheet = within(await screen.findByRole("dialog"));
    const url = sheet.getByLabelText(/Endpoint URL/);
    expect(url.closest("form")).toBeNull();
    expect(sheet.queryByText("Fix this before saving")).toBeNull();
    const submit = sheet.getByRole("button", { name: "Add endpoint" }) as HTMLButtonElement;
    fireEvent.click(submit);
    expect(submit.disabled).toBe(false);
    expect(submit.textContent).toBe("Add endpoint");
    expect(await sheet.findByText("Endpoint URL is required.")).toBeTruthy();
    fireEvent.change(url, { target: { value: "wrong" } });
    expect(sheet.getByText("Enter an http(s) URL.")).toBeTruthy();
    expect(sheet.getByText("Endpoint URL must be an http(s) URL.")).toBeTruthy();
    fireEvent.change(url, { target: { value: endpoint.url } });
    expect(sheet.queryByText("Fix this before saving")).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: "Cancel" }));
    fireEvent.click(open);
    const fresh = within(await screen.findByRole("dialog"));
    expect((fresh.getByLabelText(/Endpoint URL/) as HTMLInputElement).value).toBe("");
    expect(fresh.queryByText("Fix this before saving")).toBeNull();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });

  it("preserves event subscriptions on edit and reveals a signing secret only on create", async () => {
    const calls = mockApi({ handle: ({ method, url }) => {
      if (!url.includes("/v1/webhooks/endpoints")) return;
      if (method === "GET") return Response.json({ data: [endpoint], total_count: 1 });
      return Response.json({ ...endpoint, secret: "test_secret" });
    } });
    renderPage(<WebhooksPage />);
    fireEvent.click(await screen.findByTitle("Edit"));
    const sheet = within(await screen.findByRole("dialog"));
    fireEvent.change(sheet.getByLabelText("Description"), { target: { value: "  Updated  " } });
    fireEvent.click(sheet.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((call) => call.method === "PATCH" && call.url.endsWith("/endpoints/ep_1"))?.body)
      .toEqual({ url: endpoint.url, description: "Updated", event_types: ["user.created"] });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));
    const fresh = within(await screen.findByRole("dialog"));
    expect((fresh.getByLabelText("Description") as HTMLInputElement).value).toBe("");
    fireEvent.change(fresh.getByLabelText(/Endpoint URL/), { target: { value: endpoint.url } });
    fireEvent.click(fresh.getByRole("button", { name: "Add endpoint" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reveal secret" }));
    expect(await screen.findByText("test_secret")).toBeTruthy();
    expect(calls.find((call) => call.method === "POST" && call.url.endsWith("/endpoints"))?.body)
      .toEqual({ url: endpoint.url, description: "", event_types: [] });
  });
});
