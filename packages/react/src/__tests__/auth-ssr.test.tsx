import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { OrbitIDProvider } from "../provider";
import { SignIn, SignUp, UserProfile } from "../components/auth";
import { PK, createFakeOrbitID } from "./helpers";

describe("server rendering", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["SignIn", <SignIn />],
    ["SignUp", <SignUp />],
    ["UserProfile", <UserProfile />],
  ])("renders %s without a browser", (_name, form) => {
    vi.stubGlobal("window", undefined);
    const html = renderToString(
      <OrbitIDProvider publishableKey={PK} orbit={createFakeOrbitID()}>
        {form}
      </OrbitIDProvider>,
    );
    expect(html).toContain("aria-busy");
  });
});
