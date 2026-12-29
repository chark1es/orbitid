import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { SETTINGS_QUERY_KEY } from "../data";
import { useSettingsEditor } from "../use-settings";
import { instanceBody, mockApi } from "./harness";

async function renderEditor() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { result } = renderHook(useSettingsEditor, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.revision).toBe(1));
  return { client, result };
}

it("keeps the draft and original baseline across refetches and adopts an explicit replacement", async () => {
  let name = "Initial";
  mockApi({
    handle: () => Response.json(instanceBody((settings) => { settings.application.name = name; })),
  });
  const { result, client } = await renderEditor();
  act(() => {
    result.current.patch({ application: { name: "Editing" } });
    result.current.update((current) => ({ ...current, branding: { ...current.branding, primaryColor: "#123" } }));
  });
  name = "Refetched";
  act(() => result.current.refetch());
  await waitFor(() => expect(client.getQueryData(SETTINGS_QUERY_KEY)).toMatchObject({ application: { name } }));
  expect(result.current.settings?.application.name).toBe("Editing");
  expect(result.current.draft?.branding.primaryColor).toBe("#123");
  expect(result.current.baseline?.application.name).toBe("Initial");
  expect(result.current.revision).toBe(1);
  expect(result.current.dirty).toBe(true);

  act(() => result.current.reset());
  expect(result.current.draft).toEqual(result.current.baseline);
  expect(result.current.dirty).toBe(false);
  expect(result.current.revision).toBe(2);

  const baseline = result.current.baseline!;
  const replacement = { ...baseline, application: { ...baseline.application, name: "After delete" } };
  act(() => result.current.apply(replacement));
  expect(result.current.draft).toEqual(replacement);
  expect(result.current.baseline).toEqual(replacement);
  expect(client.getQueryData(SETTINGS_QUERY_KEY)).toEqual(replacement);
  expect(result.current.revision).toBe(3);
  expect(result.current.dirty).toBe(false);
});

it("keeps blank secrets out of a no-op save and adopts the server's masked replacement", async () => {
  const calls = mockApi({
    handle: ({ method }) => method === "PATCH" ? Response.json({ settings: { email: { resendApiKey: "••••" } } }) : undefined,
  });
  const { result } = await renderEditor();
  act(() => result.current.patch({ email: { resendApiKey: "" } }));
  expect(result.current.dirty).toBe(true);
  let noChanges!: Promise<boolean>;
  act(() => { noChanges = result.current.save(); });
  expect(result.current.saving).toBe(false);
  expect(await noChanges).toBe(true);
  expect(calls.some((call) => call.method === "PATCH")).toBe(false);
  expect(result.current.revision).toBe(1);
  act(() => result.current.patch({ email: { resendApiKey: "re_replacement", codeLength: 8 } }));
  await act(async () => { expect(await result.current.save()).toBe(true); });
  expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ email: { resendApiKey: "re_replacement", codeLength: 8 } });
  expect(result.current.draft?.email).toMatchObject({ resendApiKey: "••••", codeLength: 8 });
  expect(result.current.baseline).toEqual(result.current.draft);
  expect(result.current.dirty).toBe(false);
  expect(result.current.revision).toBe(2);
});

it("submits the draft at click time once, even when save is called twice before React renders", async () => {
  const calls = mockApi();
  const { result } = await renderEditor();
  act(() => result.current.patch({ application: { name: "First edit" } }));
  await act(async () => {
    const first = result.current.save();
    const second = result.current.save();
    result.current.patch({ application: { name: "Later edit" } });
    expect(await second).toBe(false);
    expect(await first).toBe(true);
  });
  const patches = calls.filter((call) => call.method === "PATCH");
  expect(patches).toHaveLength(1);
  expect(patches[0].body).toEqual({ application: { name: "First edit" } });
  expect(result.current.baseline?.application.name).toBe("First edit");
});
