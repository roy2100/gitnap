import path from "node:path";
import { defineConfig } from "vite";

const backendTarget = process.env.GITNAP_BACKEND_URL || "http://127.0.0.1:17920";

export default defineConfig({
  resolve: {
    alias: {
      "underreact/jsx-dev-runtime": path.resolve(
        import.meta.dirname,
        "src/vendor/underreact/jsx-dev-runtime.ts"
      ),
      "underreact/jsx-runtime": path.resolve(
        import.meta.dirname,
        "src/vendor/underreact/jsx-runtime.ts"
      ),
      underreact: path.resolve(
        import.meta.dirname,
        "src/vendor/underreact/index.ts"
      ),
    },
  },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.GITNAP_VITE_PORT) || 9245,
    strictPort: true,
    proxy: {
      "/api": {
        target: backendTarget,
        changeOrigin: true,
      },
    },
  },
  worker: {
    format: "es",
  },
});
