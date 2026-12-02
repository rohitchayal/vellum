// Load a local .env (gitignored) when present. Real environment variables win.
try {
  process.loadEnvFile?.(".env");
} catch { /* no .env file */ }
