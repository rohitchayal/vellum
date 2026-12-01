import { spawn } from "node:child_process";

const api = spawn("pnpm", ["exec", "tsx", "server/index.ts"], {
  stdio: "inherit",
  env: { ...process.env, PORT: "4732" },
});
const web = spawn("pnpm", ["exec", "vite", "--host", "0.0.0.0"], { stdio: "inherit" });

const stop = () => {
  api.kill();
  web.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
api.on("exit", stop);
web.on("exit", stop);
