import { defineConfig } from "vite";
export default defineConfig({
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  define: { "process.env": {} },
  server: { proxy: { "/api": "http://localhost:8080" } },
});
