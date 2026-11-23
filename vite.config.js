import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { execSync } from "node:child_process";

// Stamped into the header so it is obvious which build a deployed site is actually serving.
let commit = process.env.COMMIT_REF || "";
let count = "";
try { if (!commit) commit = execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { /* not a git checkout */ }
try { count = execSync("git rev-list --count HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { /* shallow or no git */ }
const buildStamp = `${count ? "#" + count + " · " : ""}${commit ? commit.slice(0, 7) + " · " : ""}${new Date().toISOString().slice(0, 16).replace("T", " ")}Z`;

export default defineConfig({
  plugins: [react()],
  define: { __BUILD_STAMP__: JSON.stringify(buildStamp) },
  server: {
    port: 5173,
    open: true,
  },
});
