import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DeferredTrendChart } from "./deferred-trend-chart";

it("loads without IntersectionObserver and lets the user retry a failed chart download", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.doMock("./trend-chart", () => {
    throw new Error("Chunk missing");
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    render(<DeferredTrendChart data={[]} tone="ink" label="Sign-ups" />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    vi.doMock("./trend-chart", () => ({
      TrendChart: ({ label }: { label: string }) => <div>{label}</div>,
    }));
    fireEvent.click(retry);
    expect(await screen.findByText("Sign-ups")).toBeTruthy();
  } finally {
    vi.doUnmock("./trend-chart");
    vi.unstubAllGlobals();
    log.mockRestore();
  }
});
