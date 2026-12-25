import { defineConfig } from "vite";

// No Preact plug-in: Vite reads `jsxImportSource` from tsconfig.json itself.
// The bundle Capacitor copies into the native projects (`webDir: "dist"`).
// `npm run dev` serves it on :5173, which an OpenPairings dev server lets
// call its API (`:manubrium_dev_origins` in its config/dev.exs).
export default defineConfig({
  server: { port: 5173, strictPort: true },
  build: { target: "es2022", outDir: "dist" },
});
