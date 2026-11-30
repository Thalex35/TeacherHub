import { createServer } from "node:http";

const requiredEnvironmentVariables = [
  "GOOGLE_GENAI_API_KEY",
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "TEACHERHUB_BASE_URL",
  "TEACHERHUB_AI_SERVICE_TOKEN",
] as const;

function validateEnvironment(): void {
  const missing = requiredEnvironmentVariables.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(", ")}.`);
  }

  for (const name of ["SUPABASE_URL", "TEACHERHUB_BASE_URL"] as const) {
    const value = process.env[name];
    if (!value) continue;

    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`${name} must be a valid HTTPS URL (local HTTP is allowed for development).`);
    }

    const isLocalHttp =
      url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((url.protocol !== "https:" && !isLocalHttp) || url.username || url.password) {
      throw new Error(`${name} must be a valid HTTPS URL (local HTTP is allowed for development).`);
    }
  }
}

function getPort(): number {
  const value = process.env["PORT"] ?? process.env["AI_PORT"] ?? "3210";
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT (or AI_PORT for local development) must be a valid TCP port.");
  }
  return port;
}

async function startServer(): Promise<void> {
  validateEnvironment();
  const host = process.env["AI_HOST"]?.trim() || "0.0.0.0";
  const port = getPort();
  const server = createServer(async (incoming, outgoing) => {
    const requestUrl = new URL(incoming.url ?? "/", "http://teacherhub-ai.local");
    if (requestUrl.pathname === "/health" && incoming.method === "GET") {
      outgoing.writeHead(200, { "content-type": "application/json" });
      outgoing.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (!/^\/api\/chat(?:\/sessions(?:\/[^/]+)?)?$/.test(requestUrl.pathname)) {
      outgoing.writeHead(404, { "content-type": "application/json" });
      outgoing.end(JSON.stringify({ error: "Not found.", code: "not_found" }));
      return;
    }

    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (typeof value === "string") headers.set(name, value);
      else if (Array.isArray(value)) headers.set(name, value.join(", "));
    }

    let requestBody: Buffer;
    try {
      const chunks: Buffer[] = [];
      let byteLength = 0;
      for await (const chunk of incoming) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        byteLength += buffer.byteLength;
        if (byteLength > 16_384) {
          outgoing.writeHead(413, { "content-type": "application/json" });
          outgoing.end(
            JSON.stringify({
              error: "The assistant request is too large.",
              code: "request_too_large",
            }),
          );
          incoming.destroy();
          return;
        }
        chunks.push(buffer);
      }
      requestBody = Buffer.concat(chunks);
    } catch (error) {
      console.error(
        `[teacherhub-ai] request read failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
      if (!outgoing.headersSent) {
        outgoing.writeHead(400, { "content-type": "application/json" });
        outgoing.end(
          JSON.stringify({ error: "The request body could not be read.", code: "invalid_body" }),
        );
      }
      return;
    }

    try {
      const requestInit: RequestInit = { headers };
      if (incoming.method !== undefined) requestInit.method = incoming.method;
      if (incoming.method !== "GET" && incoming.method !== "HEAD") {
        requestInit.body = requestBody.toString("utf8");
      }
      const request = new Request(requestUrl, requestInit);
      const { aiChatHandler } = await import("./chat-api.ts");
      const response = await aiChatHandler(request);
      const responseHeaders = Object.fromEntries(response.headers.entries());
      outgoing.writeHead(response.status, responseHeaders);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(
        `[teacherhub-ai] request failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
      if (!outgoing.headersSent) {
        outgoing.writeHead(500, { "content-type": "application/json" });
        outgoing.end(
          JSON.stringify({ error: "The assistant request failed.", code: "request_failed" }),
        );
      }
    }
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[teacherhub-ai] received ${signal}; shutting down gracefully`);

    const forceClose = setTimeout(() => {
      console.error("[teacherhub-ai] graceful shutdown timed out; closing active connections");
      server.closeAllConnections();
    }, 10_000);
    forceClose.unref();

    server.close((error) => {
      clearTimeout(forceClose);
      if (error) {
        console.error(`[teacherhub-ai] shutdown failed (${error.name})`);
        process.exitCode = 1;
        return;
      }
      console.log("[teacherhub-ai] shutdown complete");
    });
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  server.on("error", (error) => {
    console.error(`[teacherhub-ai] server failed (${error.message})`);
    process.exitCode = 1;
  });

  server.listen(port, host, () => {
    console.log(`TeacherHub AI service listening on ${host}:${port}`);
  });
}

void startServer().catch((error: unknown) => {
  console.error(
    `[teacherhub-ai] startup failed: ${error instanceof Error ? error.message : "unknown error"}`,
  );
  process.exitCode = 1;
});
