import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ command, mode }) => {
  if (command === "serve") {
    Object.assign(process.env, loadEnv(mode, process.cwd(), ["ORBITID_", "VITE_ORBITID_", "NEXT_PUBLIC_ORBITID_"]));
  }
  return {
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    plugins: [
      tailwindcss(),
      tanstackStart({
        router: { enableRouteTreeFormatting: false },
        importProtection: { client: { specifiers: [/^@orbitid\/backend(\/|$)/] } },
      }),
      nitro({ preset: "node-server" }),
      react(),
    ],
  };
});
