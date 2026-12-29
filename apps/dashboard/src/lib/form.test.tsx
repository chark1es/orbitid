import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useRecordForm } from "./form";

function setup(overrides: { valid?: () => boolean } = {}) {
  const onSubmit = vi.fn();
  const onInvalid = vi.fn();
  const hook = renderHook(() =>
    useRecordForm({
      defaultValues: { name: "", tags: [] as string[] },
      validate: ({ name }) => (overrides.valid ? !overrides.valid() : !name.trim() && ["Name is required."]),
      onSubmit,
      onInvalid,
    }),
  );
  return { ...hook, onSubmit, onInvalid };
}

describe("useRecordForm", () => {
  it("submits again once a value without a mounted field is corrected", async () => {
    const { result, onSubmit, onInvalid } = setup();
    await act(async () => void (await result.current.submit()));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onInvalid).toHaveBeenCalledWith("Name is required.");
    expect(result.current.attempted).toBe(true);

    act(() => result.current.setFieldValue("name", "Ada"));
    await act(async () => void (await result.current.submit()));
    expect(onSubmit).toHaveBeenCalledWith({ name: "Ada", tags: [] });
  });

  it("submits again when what made it invalid was outside the form", async () => {
    let valid = false;
    const { result, onSubmit, rerender } = setup({ valid: () => valid });
    await act(async () => void (await result.current.submit()));
    expect(onSubmit).not.toHaveBeenCalled();
    valid = true;
    rerender();
    await act(async () => void (await result.current.submit()));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("keeps an edit through an equal refetch and follows a changed server value, even after an undone edit", () => {
    const { result, rerender } = renderHook(
      ({ roles }) => useRecordForm({
        resetKey: roles.join(), defaultValues: { roles }, validate: () => false, onSubmit: () => {},
      }),
      { initialProps: { roles: ["member"] } },
    );
    act(() => result.current.setFieldValue("roles", ["member", "support"]));
    rerender({ roles: ["member"] });
    expect(result.current.values.roles).toEqual(["member", "support"]);
    act(() => result.current.setFieldValue("roles", ["member"]));
    rerender({ roles: ["member", "auditor"] });
    expect(result.current.values.roles).toEqual(["member", "auditor"]);
  });

  it("reports an invalid attempt every time, not only the first", async () => {
    const { result, onInvalid } = setup();
    await act(async () => void (await result.current.submit()));
    await act(async () => void (await result.current.submit()));
    expect(onInvalid).toHaveBeenCalledTimes(2);
  });

  it("forgets the attempt and the draft when it is reset for another record", async () => {
    const { result, onSubmit } = setup();
    await act(async () => void (await result.current.submit()));
    act(() => result.current.reset({ name: "Grace", tags: ["x"] }));
    expect(result.current.attempted).toBe(false);
    expect(result.current.values).toEqual({ name: "Grace", tags: ["x"] });
    await act(async () => void (await result.current.submit()));
    expect(onSubmit).toHaveBeenCalledWith({ name: "Grace", tags: ["x"] });
    act(() => result.current.reset());
    expect(result.current.values).toEqual({ name: "", tags: [] });
  });

  it("ignores a second submit while the first is saving", async () => {
    const { result, onSubmit } = setup({ valid: () => true });
    let finish!: () => void;
    onSubmit.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    let first: Promise<unknown> | undefined;
    await act(async () => { first = result.current.submit(); void result.current.submit(); });
    expect(result.current.pending).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); await first; });
    expect(result.current.pending).toBe(false);
  });
});
