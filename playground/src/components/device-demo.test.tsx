// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DeviceDemo } from "./device-demo";
import { startDeviceFlow } from "@/lib/actions";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useHydrated: () => true,
  useRouter: () => ({}),
  isRedirect: () => false,
}));
vi.mock("@/lib/actions", () => ({
  createDeviceApplication: vi.fn(),
  pollDeviceFlow: vi.fn(),
  resetDeviceFlow: vi.fn(),
  startDeviceFlow: vi.fn(async () => ({ ok: true, message: "Code BCDF-2345 for CLI." })),
}));

afterEach(cleanup);

it("revalidates /device after starting a request", async () => {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(
    <QueryClientProvider client={client}>
      <DeviceDemo
        secretKeyPresent
        instanceUrl="http://localhost:4000"
        flow={null}
        checkedAt={0}
        applications={[{ id: "oa_1", name: "CLI", clientId: "oa_client", public: true, scopes: "openid" }]}
      />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText("Scopes"), { target: { value: "openid" } });
  fireEvent.click(screen.getByRole("button", { name: "Request a device code" }));
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["/device"] }));
  expect(startDeviceFlow).toHaveBeenCalledWith({
    data: { clientId: "oa_client", applicationId: "oa_1", applicationName: "CLI", scopes: "openid" },
  });
  expect(await screen.findByText("Code BCDF-2345 for CLI.")).toBeTruthy();
});
