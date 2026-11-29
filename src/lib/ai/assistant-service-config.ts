type AssistantServiceConfiguration =
  | { ok: true; endpoint: URL; serviceToken: string; authorization: string }
  | {
      ok: false;
      error: { code: "configuration_error"; message: string };
    };

function getServiceEndpoint(value: string | undefined): URL | undefined {
  if (!value) return undefined;
  try {
    const url = new URL("/api/chat", value);
    const isLocalHttp =
      url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.protocol !== "https:" && !isLocalHttp) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

export function resolveAssistantServiceConfiguration(
  endpointValue: string | undefined,
  serviceToken: string | undefined,
  authorization: string | null,
): AssistantServiceConfiguration {
  const endpoint = getServiceEndpoint(endpointValue);
  if (!authorization || !serviceToken || !endpoint) {
    return {
      ok: false,
      error: {
        code: "configuration_error",
        message: "Teacher Desk AI is not configured.",
      },
    };
  }

  return { ok: true, endpoint, serviceToken, authorization };
}
