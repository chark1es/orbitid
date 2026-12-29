import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MetadataEditors } from "./metadata-editors";

it("keeps edits on equivalent server data, blocks invalid JSON and submits only changed objects", async () => {
  const save = vi.fn();
  const editor = () => <MetadataEditors fields={[
    { key: "public_metadata", label: "Public", value: { name: "Ada" } },
    { key: "private_metadata", label: "Private", value: {} },
  ]} onSubmit={save} />;
  const { rerender } = render(editor());
  const input = screen.getByLabelText("Public") as HTMLTextAreaElement;
  const button = screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
  fireEvent.change(input, { target: { value: "{" } });
  expect(screen.getByText("Fix invalid JSON before saving.")).toBeTruthy();
  expect(button.disabled).toBe(true);
  fireEvent.change(input, { target: { value: '{"name":null}' } });
  rerender(editor());
  expect(screen.getByText("1 field changed")).toBeTruthy();
  fireEvent.click(button);
  await waitFor(() => expect(save).toHaveBeenCalledWith({ public_metadata: { name: null } }));
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  expect(JSON.parse(input.value)).toEqual({ name: "Ada" });
  expect(button.disabled).toBe(true);
});

it("keeps a draft on refresh, resets to the latest server data and switches records cleanly", () => {
  const editor = (id: string, version: number) => (
    <MetadataEditors key={id} fields={[{ key: "public_metadata", label: "Public", value: { version } }]} onSubmit={() => {}} />
  );
  const { rerender } = render(editor("one", 1));
  const value = () => JSON.parse((screen.getByLabelText("Public") as HTMLTextAreaElement).value);
  fireEvent.change(screen.getByLabelText("Public"), { target: { value: '{"draft":true}' } });
  rerender(editor("one", 2));
  expect(value()).toEqual({ draft: true });
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  expect(value()).toEqual({ version: 2 });
  fireEvent.change(screen.getByLabelText("Public"), { target: { value: '{"draft":true}' } });
  rerender(editor("two", 3));
  expect(value()).toEqual({ version: 3 });
});
