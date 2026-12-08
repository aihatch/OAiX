import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 前端开发端口；/api 代理到 Node sidecar（默认 4000）
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:4000",
        changeOrigin: true,
      },
    },
  },
});
