import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import test from "node:test";

const packageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function getAvailablePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  await new Promise((resolveClose, reject) =>
    probe.close((error) => (error ? reject(error) : resolveClose())),
  );
  return address.port;
}

test(
  "production server uses Railway PORT, binds publicly, and serves health",
  { skip: process.platform === "win32" ? "Child process signal handling differs on Windows" : false },
  async (t) => {
  const port = await getAvailablePort();
  const child = spawn(process.execPath, ["server.ts"], {
    cwd: packageDirectory,
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      AI_PORT: String(port + 1),
      AI_HOST: "",
      GOOGLE_GENAI_API_KEY: "test-google-key",
      SUPABASE_URL: "https://supabase.example",
      SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
      TEACHERHUB_BASE_URL: "https://teacherhub.example",
      TEACHERHUB_AI_SERVICE_TOKEN: "test-service-token",
    },
    stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
  });
  child.on("error", (error) => {
    output += `\nFailed to spawn server process: ${error.message}`;
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
  });

  let response;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      assert.fail(`Server exited before becoming healthy: ${output}`);
    }
    try {
      response = await fetch(`http://127.0.0.1:${port}/health`);
      break;
    } catch {
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
  }

  assert.ok(response, `Server did not become healthy: ${output}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
  assert.match(output, new RegExp(`listening on 0\\.0\\.0\\.0:${port}`));

  const exitPromise = once(child, "exit");
  child.kill("SIGTERM");
  const [exitCode, signal] = await exitPromise;
  assert.equal(signal, null);
  assert.equal(exitCode, 0);
  assert.match(output, /shutdown complete/);
});

test("server startup reports missing configuration without starting", async () => {
  const environment = { ...process.env, NODE_ENV: "production", PORT: "3210" };
  for (const name of [
    "GOOGLE_GENAI_API_KEY",
    "SUPABASE_URL",
    "SUPABASE_PUBLISHABLE_KEY",
    "TEACHERHUB_BASE_URL",
    "TEACHERHUB_AI_SERVICE_TOKEN",
  ]) {
    delete environment[name];
  }

  const child = spawn(process.execPath, ["server.ts"], {
    cwd: packageDirectory,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
  });
  const [exitCode] = await once(child, "exit");

  assert.equal(exitCode, 1);
  assert.match(output, /startup failed: Missing required environment variable/);
  assert.match(output, /GOOGLE_GENAI_API_KEY/);
  assert.doesNotMatch(output, /test-google-key|test-service-token/);
});
