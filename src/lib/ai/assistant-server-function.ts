import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  assistantConversationResponseSchema,
  assistantSessionDeleteResponseSchema,
  assistantSessionListResponseSchema,
  assistantTurnInputSchema,
  assistantTurnResponseSchema,
  type AssistantConversationResponse,
  type AssistantSessionSummary,
  type AssistantActionResult,
} from "./assistant-contracts";
import { resolveAssistantServiceConfiguration } from "./assistant-service-config";

function errorResult(code: string, message: string): AssistantActionResult {
  return { ok: false, error: { code, message } };
}

type AssistantOperationResult<T> =
  { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

async function callAssistantService(
  path: string,
  method: "GET" | "DELETE",
  query?: Record<string, string>,
): Promise<AssistantOperationResult<unknown>> {
  const request = getRequest();
  const serviceConfig = resolveAssistantServiceConfiguration(
    env.TEACHERHUB_AI_SERVICE_URL,
    env.TEACHERHUB_AI_SERVICE_TOKEN,
    request.headers.get("authorization"),
  );
  if (!serviceConfig.ok) {
    return { ok: false, error: serviceConfig.error };
  }

  const endpoint = new URL(path, serviceConfig.endpoint.origin);
  for (const [key, value] of Object.entries(query ?? {})) {
    endpoint.searchParams.set(key, value);
  }
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method,
      headers: {
        authorization: serviceConfig.authorization,
        "x-teacherhub-ai-service-token": serviceConfig.serviceToken,
      },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    console.error(
      `[teacherhub-ai-proxy] history request failed (${error instanceof Error ? error.name : "unknown error"})`,
    );
    return {
      ok: false,
      error: {
        code: "assistant_unavailable",
        message: "Teacher Desk AI is temporarily unavailable.",
      },
    };
  }

  let result: unknown;
  try {
    result = await response.json();
  } catch {
    return {
      ok: false,
      error: {
        code: "invalid_service_response",
        message: "Teacher Desk AI returned an invalid response.",
      },
    };
  }
  if (!response.ok) {
    const error =
      typeof result === "object" && result !== null
        ? (result as Record<string, unknown>)
        : undefined;
    return {
      ok: false,
      error: {
        code: typeof error?.["code"] === "string" ? error["code"] : "assistant_request_failed",
        message:
          typeof error?.["error"] === "string"
            ? error["error"]
            : "Teacher Desk AI could not process this request.",
      },
    };
  }
  return { ok: true, data: result };
}

export const sendTeacherAssistantTurn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(assistantTurnInputSchema)
  .handler(async ({ data }): Promise<AssistantActionResult> => {
    const request = getRequest();
    const authorization = request.headers.get("authorization");
    const serviceConfig = resolveAssistantServiceConfiguration(
      env.TEACHERHUB_AI_SERVICE_URL,
      env.TEACHERHUB_AI_SERVICE_TOKEN,
      authorization,
    );
    if (!serviceConfig.ok) return serviceConfig;

    let response: Response;
    try {
      response = await fetch(serviceConfig.endpoint, {
        method: "POST",
        headers: {
          authorization: serviceConfig.authorization,
          "content-type": "application/json",
          "x-teacherhub-ai-service-token": serviceConfig.serviceToken,
        },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (error) {
      console.error(
        `[teacherhub-ai-proxy] request failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
      return errorResult("assistant_unavailable", "Teacher Desk AI is temporarily unavailable.");
    }

    let rawResponse: unknown;
    try {
      rawResponse = await response.json();
    } catch {
      return errorResult(
        "invalid_service_response",
        "Teacher Desk AI returned an invalid response.",
      );
    }

    const parsedResponse = assistantTurnResponseSchema.safeParse(rawResponse);
    if (!parsedResponse.success) {
      return errorResult(
        "invalid_service_response",
        "Teacher Desk AI returned an invalid response.",
      );
    }

    if (!response.ok) {
      return {
        ok: false,
        error: {
          code: parsedResponse.data.code ?? "assistant_request_failed",
          message: parsedResponse.data.error ?? "Teacher Desk AI could not process this request.",
        },
        response: parsedResponse.data,
      };
    }

    return { ok: true, response: parsedResponse.data };
  });

export const listTeacherAssistantSessions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      offset: z.number().int().min(0).max(10_000),
      limit: z.number().int().min(1).max(100),
    }),
  )
  .handler(
    async ({
      data,
    }): Promise<
      AssistantOperationResult<{
        sessions: AssistantSessionSummary[];
        totalItems: number;
        offset: number;
        limit: number;
      }>
    > => {
      const result = await callAssistantService("/api/chat/sessions", "GET", {
        offset: String(data.offset),
        limit: String(data.limit),
      });
      if (!result.ok) return result;
      const parsed = assistantSessionListResponseSchema.safeParse(result.data);
      if (!parsed.success) {
        return {
          ok: false,
          error: {
            code: "invalid_service_response",
            message: "Teacher Desk AI returned invalid conversation history.",
          },
        };
      }
      return { ok: true, data: parsed.data };
    },
  );

export const loadTeacherAssistantSession = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(z.object({ sessionId: z.string().min(1).max(128) }))
  .handler(async ({ data }): Promise<AssistantOperationResult<AssistantConversationResponse>> => {
    const result = await callAssistantService(
      `/api/chat/sessions/${encodeURIComponent(data.sessionId)}`,
      "GET",
    );
    if (!result.ok) return result;
    const parsed = assistantConversationResponseSchema.safeParse(result.data);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: "invalid_service_response",
          message: "Teacher Desk AI returned an invalid conversation.",
        },
      };
    }
    return { ok: true, data: parsed.data };
  });

export const deleteTeacherAssistantSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(z.object({ sessionId: z.string().min(1).max(128) }))
  .handler(async ({ data }): Promise<AssistantOperationResult<{ deleted: true }>> => {
    const result = await callAssistantService(
      `/api/chat/sessions/${encodeURIComponent(data.sessionId)}`,
      "DELETE",
    );
    if (!result.ok) return result;
    const parsed = assistantSessionDeleteResponseSchema.safeParse(result.data);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: "invalid_service_response",
          message: "Teacher Desk AI returned an invalid deletion response.",
        },
      };
    }
    return { ok: true, data: parsed.data };
  });
