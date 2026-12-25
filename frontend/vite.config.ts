import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backendTarget = process.env.GITNAP_BACKEND_URL || "http://127.0.0.1:17920";

export default defineConfig({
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
  plugins: [react()],
});
