import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// Preview inherits the dev proxy and host allowlist. Read both when the server starts.
export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    allowedHosts: (process.env.ALLOWED_HOSTS ?? "").split(",").map(host => host.trim()).filter(Boolean),
    proxy: { "/api": process.env.API_URL ?? "http://localhost:3000" },
  },
  preview: { port: 5173 },
});
