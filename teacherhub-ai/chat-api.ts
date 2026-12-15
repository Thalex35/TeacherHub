import {
  getPendingUserInputRequests,
  Runner,
  type BaseLlm,
  type BaseSessionService,
  type Event,
} from "@google/adk";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";

import {
  CalendarEventEndpointError,
  authenticateCalendarRequest,
  type AuthenticatedCalendarRequest,
} from "../src/lib/server/calendar-event-endpoint.ts";
import { createAuthenticatedRootAgent, type AuthenticatedAgentOptions } from "./agent.ts";
import { SupabaseAssistantSessionService } from "./supabase-session-service.ts";

const APP_NAME = "teacherhub_assistant";
const AGENT_NAME = "teacherhub_assistant";
const MAX_BODY_BYTES = 64_000;
const MAX_MESSAGE_LENGTH = 4_000;
const MAX_SESSION_EVENTS = 300;
const MAX_TURN_DURATION_MS = 90_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_REQUESTS = 30;

const sessionIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);
const gradeFileAttachmentSchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    rows: z
      .array(
        z
          .object({
            first_name: z.string().trim().min(1).max(120),
            last_name: z.string().trim().min(1).max(120),
            class_name: z.string().trim().min(1).max(120),
            score: z
              .number()
              .finite()
              .min(0)
              .max(1_000)
              .refine((value) => Number(value.toFixed(2)) === value),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
const chatRequestSchema = z.union([
  z
    .object({
      message: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
      sessionId: sessionIdSchema.optional(),
      gradeFile: gradeFileAttachmentSchema.optional(),
    })
    .strict(),
  z
    .object({
      sessionId: sessionIdSchema,
      confirmation: z
        .object({
          interruptId: z.string().min(1).max(256),
          confirmed: z.boolean(),
        })
        .strict(),
    })
    .strict(),
]);

type ChatRequest = z.infer<typeof chatRequestSchema>;
type AuthenticatedChatContext = AuthenticatedCalendarRequest;

type ChatAgentOptions = Required<
  Pick<
    AuthenticatedAgentOptions,
    "accessToken" | "userId" | "teacherHubBaseUrl" | "confirmationSecret"
  >
> &
  Pick<AuthenticatedAgentOptions, "fetchImplementation" | "model">;

type ChatApiDependencies = {
  authenticate: (request: Request) => Promise<AuthenticatedChatContext>;
  sessionService?: BaseSessionService;
  serviceToken: string | undefined;
  teacherHubBaseUrl: string | undefined;
  createAgent: (options: ChatAgentOptions) => ReturnType<typeof createAuthenticatedRootAgent>;
  model?: string | BaseLlm;
  fetchImplementation?: typeof fetch;
  now: () => number;
};

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
};

type PendingConfirmation = {
  interruptId: string;
  toolName: string;
  message: string;
  theme?: "light" | "dark" | "system";
  language?: "en" | "fr" | "ht";
  event?: z.infer<typeof eventPreviewSchema>;
  change?: { title: string; summary: string };
};

const themePreviewSchema = z.enum(["light", "dark", "system"]);
const languagePreviewSchema = z.enum(["en", "fr", "ht"]);
const changePreviewSchema = z
  .object({
    title: z.string().min(1).max(120),
    summary: z.string().max(40_000),
  })
  .strict();
const clientActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("set_theme"),
      theme: themePreviewSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("set_language"),
      language: languagePreviewSchema,
    })
    .strict(),
]);

const eventPreviewSchema = z
  .object({
    title: z.string(),
    event_date: z.string(),
    start_time: z.string().optional(),
    end_time: z.string().optional(),
    class_name: z.string().optional(),
    section: z.string().optional(),
    description: z.string().optional(),
    event_type: z.string(),
  })
  .strict();

type CreatedEvent = {
  id: string;
  title: string;
  event_date: string;
  start_time: string | null;
  end_time: string | null;
  description: string | null;
  event_type: string;
};

function jsonError(status: number, code: string, message: string, extra = {}) {
  return Response.json({ error: message, code, ...extra }, { status });
}

function serviceTokenMatches(request: Request, expectedToken: string): boolean {
  const provided = request.headers.get("x-teacherhub-ai-service-token");
  if (!provided) return false;
  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expectedToken);
  return (
    providedBytes.length === expectedBytes.length && timingSafeEqual(providedBytes, expectedBytes)
  );
}

function getTrustedTeacherHubBaseUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const isLocalHttp =
      url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.protocol !== "https:" && !isLocalHttp) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

function getTranscript(events: Event[]): ChatMessage[] {
  return events
    .flatMap((event) => {
      const role: ChatMessage["role"] | undefined =
        event.author === "user" ? "user" : event.author === AGENT_NAME ? "assistant" : undefined;
      if (!role) return [];

      const text = (event.content?.parts ?? [])
        .map((part) => part.text)
        .filter((part): part is string => typeof part === "string")
        .join("\n")
        .trim();
      return text ? [{ id: event.id, role, text }] : [];
    })
    .slice(-100);
}

function getPendingConfirmations(events: Event[]): PendingConfirmation[] {
  return getPendingUserInputRequests(events)
    .filter((request) => request.kind === "confirmation")
    .map((request) => {
      const payload =
        typeof request.payload === "object" && request.payload !== null
          ? (request.payload as Record<string, unknown>)
          : undefined;
      const parsedEvent = payload ? eventPreviewSchema.safeParse(payload["event"]) : undefined;
      const parsedTheme = payload ? themePreviewSchema.safeParse(payload["theme"]) : undefined;
      const parsedLanguage = payload
        ? languagePreviewSchema.safeParse(payload["language"])
        : undefined;
      const parsedChange = payload ? changePreviewSchema.safeParse(payload["change"]) : undefined;
      return {
        interruptId: request.interruptId,
        toolName: request.toolName ?? "",
        message: request.message ?? "The assistant is requesting confirmation.",
        ...(parsedTheme?.success ? { theme: parsedTheme.data } : {}),
        ...(parsedLanguage?.success ? { language: parsedLanguage.data } : {}),
        ...(parsedEvent?.success ? { event: parsedEvent.data } : {}),
        ...(parsedChange?.success ? { change: parsedChange.data } : {}),
      };
    });
}

function isCreatedEvent(value: unknown): value is CreatedEvent {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  return (
    typeof event["id"] === "string" &&
    typeof event["title"] === "string" &&
    typeof event["event_date"] === "string" &&
    (typeof event["start_time"] === "string" || event["start_time"] === null) &&
    (typeof event["end_time"] === "string" || event["end_time"] === null) &&
    (typeof event["description"] === "string" || event["description"] === null) &&
    typeof event["event_type"] === "string"
  );
}

function getCreatedEvents(events: Event[], afterEventCount: number): CreatedEvent[] {
  const created = new Map<string, CreatedEvent>();
  for (const event of events.slice(afterEventCount)) {
    for (const part of event.content?.parts ?? []) {
      const response = part.functionResponse;
      if (response?.name !== "create_calendar_event") continue;
      const result = response.response;
      if (typeof result !== "object" || result === null || Array.isArray(result)) continue;
      const eventValue = (result as Record<string, unknown>)["event"];
      if (isCreatedEvent(eventValue)) created.set(eventValue.id, eventValue);
    }
  }
  return [...created.values()];
}

function getClientActions(events: Event[], afterEventCount: number) {
  const actions: z.infer<typeof clientActionSchema>[] = [];
  for (const event of events.slice(afterEventCount)) {
    for (const part of event.content?.parts ?? []) {
      const response = part.functionResponse;
      if (
        (response?.name !== "set_theme" && response?.name !== "set_language") ||
        typeof response.response !== "object" ||
        response.response === null
      ) {
        continue;
      }
      const action = (response.response as Record<string, unknown>)["clientAction"];
      if (typeof action !== "object" || action === null || Array.isArray(action)) continue;
      const parsedAction = clientActionSchema.safeParse(action);
      if (parsedAction.success) actions.push(parsedAction.data);
    }
  }
  return actions;
}

function getDataChanged(events: Event[], afterEventCount: number): boolean {
  for (const event of events.slice(afterEventCount)) {
    for (const part of event.content?.parts ?? []) {
      const response = part.functionResponse;
      if (
        response?.name !== "manage_teacherhub_settings" &&
        response?.name !== "create_teacherhub_evaluation" &&
        response?.name !== "import_teacherhub_grades"
      ) {
        continue;
      }
      if (
        typeof response.response === "object" &&
        response.response !== null &&
        "dataChanged" in response.response &&
        response.response["dataChanged"] === true
      ) {
        return true;
      }
    }
  }
  return false;
}

function hasAssistantText(events: Event[], afterEventCount: number): boolean {
  return events
    .slice(afterEventCount)
    .some(
      (event) =>
        event.author === AGENT_NAME &&
        (event.content?.parts ?? []).some(
          (part) => typeof part.text === "string" && part.text.trim().length > 0,
        ),
    );
}

function getModelResponseError(events: Event[], afterEventCount: number): string | undefined {
  const errorEvent = events
    .slice(afterEventCount)
    .find(
      (event) =>
        event.author === AGENT_NAME &&
        typeof event.errorCode === "string" &&
        event.errorCode.length > 0,
    );
  if (!errorEvent || !errorEvent.errorCode) return undefined;
  return /^[A-Z0-9_]{1,40}$/.test(errorEvent.errorCode) ? errorEvent.errorCode : "UNKNOWN_ERROR";
}

function hasSuccessfulMemoryChange(events: Event[], afterEventCount: number): boolean {
  return events.slice(afterEventCount).some((event) =>
    (event.content?.parts ?? []).some((part) => {
      const response = part.functionResponse;
      if (response?.name !== "manage_teacher_memory") return false;
      const result = response.response;
      return (
        typeof result === "object" &&
        result !== null &&
        ("memory" in result || ("deleted" in result && result["deleted"] === true))
      );
    }),
  );
}

function withLock<T>(
  locks: Map<string, Promise<void>>,
  key: string,
  action: () => Promise<T>,
): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => hold);
  locks.set(key, tail);

  return previous.then(action).finally(() => {
    release();
    if (locks.get(key) === tail) locks.delete(key);
  });
}

export function createAiChatHandler(
  overrides: Partial<ChatApiDependencies> = {},
): (request: Request) => Promise<Response> {
  const dependencies: ChatApiDependencies = {
    authenticate: (request) => authenticateCalendarRequest(request, process.env),
    serviceToken: process.env["TEACHERHUB_AI_SERVICE_TOKEN"],
    teacherHubBaseUrl: process.env["TEACHERHUB_BASE_URL"],
    createAgent: (options) => createAuthenticatedRootAgent(options),
    fetchImplementation: fetch,
    now: Date.now,
    ...overrides,
  };
  const locks = new Map<string, Promise<void>>();
  const rateLimits = new Map<string, { startedAt: number; count: number }>();

  return async (request) => {
    const requestUrl = new URL(request.url);
    const path = requestUrl.pathname;
    const sessionPathMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)$/);
    const isHistoryList = path === "/api/chat/sessions" && request.method === "GET";
    const isSessionRequest =
      sessionPathMatch !== null && ["GET", "DELETE"].includes(request.method);
    const isChatTurn = path === "/api/chat" && request.method === "POST";
    if (!isHistoryList && !isSessionRequest && !isChatTurn) {
      return path === "/api/chat" ||
        path === "/api/chat/sessions" ||
        path.startsWith("/api/chat/sessions/")
        ? jsonError(405, "method_not_allowed", "The requested assistant method is not allowed.")
        : jsonError(404, "not_found", "The requested assistant resource was not found.");
    }

    if (!dependencies.serviceToken) {
      return jsonError(503, "configuration_error", "The AI service is not configured.");
    }
    if (!serviceTokenMatches(request, dependencies.serviceToken)) {
      return jsonError(401, "unauthorized", "The AI service request is unauthorized.");
    }

    let authenticated: AuthenticatedChatContext;
    try {
      authenticated = await dependencies.authenticate(request);
    } catch (error) {
      if (error instanceof CalendarEventEndpointError) {
        return jsonError(error.status, error.code, error.message);
      }
      console.error(
        `[teacherhub-ai] authentication failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
      return jsonError(
        503,
        "authentication_unavailable",
        "TeacherHub authentication is unavailable.",
      );
    }

    const sessionService =
      dependencies.sessionService ??
      new SupabaseAssistantSessionService(authenticated.supabase, authenticated.userId);

    if (isHistoryList) {
      const offset = Number(requestUrl.searchParams.get("offset") ?? 0);
      const limit = Number(requestUrl.searchParams.get("limit") ?? 50);
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > 10_000 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100
      ) {
        return jsonError(400, "invalid_pagination", "The conversation history page is invalid.");
      }

      try {
        const result = await sessionService.listSessions({
          appName: APP_NAME,
          userId: authenticated.userId,
          offset,
          limit,
          order: "desc",
        });
        return Response.json({
          sessions: result.sessions.map((session) => ({
            id: session.id,
            title:
              typeof session.state["title"] === "string"
                ? session.state["title"]
                : "New conversation",
            updatedAt: new Date(session.lastUpdateTime).toISOString(),
          })),
          totalItems: result.totalItems,
          offset,
          limit,
        });
      } catch (error) {
        console.error(
          `[teacherhub-ai] history list failed (${error instanceof Error ? error.name : "unknown error"})`,
        );
        return jsonError(
          503,
          "history_unavailable",
          "Assistant conversation history could not be loaded.",
        );
      }
    }

    if (sessionPathMatch) {
      let sessionId: string;
      try {
        sessionId = decodeURIComponent(sessionPathMatch[1] ?? "");
      } catch {
        return jsonError(400, "invalid_session", "The assistant conversation ID is invalid.");
      }
      if (!sessionIdSchema.safeParse(sessionId).success) {
        return jsonError(400, "invalid_session", "The assistant conversation ID is invalid.");
      }

      try {
        const session = await sessionService.getSession({
          appName: APP_NAME,
          userId: authenticated.userId,
          sessionId,
        });
        if (!session) {
          return jsonError(404, "session_not_found", "This assistant conversation was not found.");
        }
        if (request.method === "DELETE") {
          await sessionService.deleteSession({
            appName: APP_NAME,
            userId: authenticated.userId,
            sessionId,
          });
          return Response.json({ deleted: true });
        }
        return Response.json({
          sessionId: session.id,
          messages: getTranscript(session.events),
          pendingConfirmations: getPendingConfirmations(session.events),
        });
      } catch (error) {
        console.error(
          `[teacherhub-ai] history request failed (${error instanceof Error ? error.name : "unknown error"})`,
        );
        return jsonError(
          503,
          "history_unavailable",
          "The assistant conversation could not be loaded or deleted.",
        );
      }
    }

    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
      return jsonError(415, "unsupported_media_type", "Send the assistant turn as JSON.");
    }

    let body: string;
    try {
      body = await request.text();
    } catch {
      return jsonError(400, "invalid_body", "The request body could not be read.");
    }
    if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) {
      return jsonError(413, "request_too_large", "The assistant request is too large.");
    }

    let rawInput: unknown;
    try {
      rawInput = JSON.parse(body);
    } catch {
      return jsonError(400, "invalid_json", "The request body must be valid JSON.");
    }
    const parsedInput = chatRequestSchema.safeParse(rawInput);
    if (!parsedInput.success) {
      return jsonError(400, "invalid_request", "The assistant request is invalid.");
    }

    const rateLimit = rateLimits.get(authenticated.userId);
    const now = dependencies.now();
    if (rateLimit && now - rateLimit.startedAt < RATE_LIMIT_WINDOW_MS) {
      if (rateLimit.count >= RATE_LIMIT_REQUESTS) {
        return jsonError(429, "rate_limited", "Too many assistant requests. Try again shortly.");
      }
      rateLimit.count += 1;
    } else {
      rateLimits.set(authenticated.userId, { startedAt: now, count: 1 });
    }

    const input: ChatRequest = parsedInput.data;
    let session;
    try {
      if ("message" in input) {
        session = input.sessionId
          ? await sessionService.getSession({
              appName: APP_NAME,
              userId: authenticated.userId,
              sessionId: input.sessionId,
            })
          : await sessionService.createSession({
              appName: APP_NAME,
              userId: authenticated.userId,
            });
      } else {
        session = await sessionService.getSession({
          appName: APP_NAME,
          userId: authenticated.userId,
          sessionId: input.sessionId,
        });
      }
      if (!session) {
        return jsonError(404, "session_not_found", "This assistant conversation was not found.");
      }
    } catch (error) {
      console.error(
        `[teacherhub-ai] session lookup failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
      return jsonError(
        503,
        "session_unavailable",
        "The assistant conversation could not be loaded.",
      );
    }

    const lockKey = JSON.stringify([authenticated.userId, session.id]);
    return withLock(locks, lockKey, async () => {
      let currentSession: Awaited<ReturnType<typeof sessionService.getSession>>;
      try {
        currentSession = await sessionService.getSession({
          appName: APP_NAME,
          userId: authenticated.userId,
          sessionId: session.id,
        });
      } catch (error) {
        console.error(
          `[teacherhub-ai] session refresh failed (${error instanceof Error ? error.name : "unknown error"})`,
        );
        return jsonError(
          503,
          "session_unavailable",
          "The assistant conversation could not be loaded.",
        );
      }
      if (!currentSession) {
        return jsonError(404, "session_not_found", "This assistant conversation was not found.");
      }
      if (currentSession.events.length >= MAX_SESSION_EVENTS) {
        return jsonError(409, "session_limit", "Start a new assistant conversation to continue.");
      }

      const pending = getPendingConfirmations(currentSession.events);
      let newMessage: {
        role: "user";
        parts: Array<{ text: string } | { functionResponse: Record<string, unknown> }>;
      };
      if ("message" in input) {
        if (pending.length > 0) {
          return Response.json(
            {
              error: "Resolve the pending change confirmation before sending another message.",
              code: "confirmation_pending",
              sessionId: session.id,
              messages: getTranscript(currentSession.events),
              pendingConfirmations: pending,
              createdEvents: [],
            },
            { status: 409 },
          );
        }
        newMessage = {
          role: "user",
          parts: [
            {
              text: input.gradeFile
                ? [
                    input.message,
                    "",
                    "The teacher attached a grade document.",
                    "The following rows contain student names, classes, and scores:",
                    JSON.stringify(input.gradeFile.rows),
                  ].join("\n")
                : input.message,
            },
          ],
        };
      } else {
        const confirmation = pending.find(
          (request) => request.interruptId === input.confirmation.interruptId,
        );
        if (
          !confirmation ||
          ![
            "create_calendar_event",
            "set_theme",
            "set_language",
            "manage_teacherhub_settings",
            "create_teacherhub_evaluation",
            "import_teacherhub_grades",
          ].includes(confirmation.toolName)
        ) {
          return jsonError(
            409,
            "confirmation_not_pending",
            "This confirmation is invalid, expired, or already handled.",
          );
        }
        newMessage = {
          role: "user",
          parts: [
            {
              functionResponse: {
                id: confirmation.interruptId,
                name: "adk_request_confirmation",
                response: { confirmed: input.confirmation.confirmed },
              },
            },
          ],
        };
      }

      const trustedBaseUrl = getTrustedTeacherHubBaseUrl(dependencies.teacherHubBaseUrl);
      if (!trustedBaseUrl) {
        return jsonError(503, "configuration_error", "The TeacherHub API URL is not configured.");
      }

      const eventCountBeforeTurn = currentSession.events.length;
      const agent = dependencies.createAgent({
        accessToken: authenticated.accessToken,
        userId: authenticated.userId,
        teacherHubBaseUrl: trustedBaseUrl,
        confirmationSecret: dependencies.serviceToken ?? "",
        ...(dependencies.fetchImplementation
          ? { fetchImplementation: dependencies.fetchImplementation }
          : {}),
        ...(dependencies.model ? { model: dependencies.model } : {}),
      });
      const runner = new Runner({
        appName: APP_NAME,
        agent,
        sessionService,
      });

      let runError: unknown;
      try {
        for await (const _event of runner.runAsync({
          userId: authenticated.userId,
          sessionId: session.id,
          newMessage,
          abortSignal: AbortSignal.timeout(MAX_TURN_DURATION_MS),
        })) {
          // The session service records each event for the response and next turn.
        }
      } catch (error) {
        runError = error;
      }

      const updatedSession = await sessionService.getSession({
        appName: APP_NAME,
        userId: authenticated.userId,
        sessionId: session.id,
      });
      if (!updatedSession) {
        return jsonError(
          500,
          "session_unavailable",
          "The assistant conversation could not be loaded.",
        );
      }

      const createdEvents = getCreatedEvents(updatedSession.events, eventCountBeforeTurn);
      const clientActions = getClientActions(updatedSession.events, eventCountBeforeTurn);
      const dataChanged = getDataChanged(updatedSession.events, eventCountBeforeTurn);
      const memoryChanged = hasSuccessfulMemoryChange(updatedSession.events, eventCountBeforeTurn);
      const pendingConfirmations = getPendingConfirmations(updatedSession.events);
      const modelResponseError = getModelResponseError(updatedSession.events, eventCountBeforeTurn);
      const emptyAssistantResponse =
        !runError &&
        pendingConfirmations.length === 0 &&
        !hasAssistantText(updatedSession.events, eventCountBeforeTurn);
      const turnFailed = Boolean(runError) || emptyAssistantResponse;
      const changeApplied =
        createdEvents.length > 0 || clientActions.length > 0 || dataChanged || memoryChanged;
      const response = {
        sessionId: session.id,
        messages: getTranscript(updatedSession.events),
        pendingConfirmations,
        createdEvents,
        clientActions,
        dataChanged,
        ...(turnFailed
          ? {
              warning: changeApplied
                ? "A confirmed change was applied, but the assistant response did not finish. Verify it before retrying."
                : "The assistant could not finish this turn. You can retry safely.",
            }
          : {}),
      };

      if (turnFailed && !changeApplied) {
        const failureReason = runError
          ? runError instanceof Error
            ? runError.name
            : "unknown error"
          : modelResponseError
            ? `model response ${modelResponseError}`
            : "empty assistant response";
        console.error(`[teacherhub-ai] turn failed (${failureReason})`);
        return Response.json(
          {
            ...response,
            error: modelResponseError
              ? `The AI provider returned an error (${modelResponseError}). Please retry.`
              : emptyAssistantResponse
                ? "Teacher Desk AI did not return a response. Please retry."
                : "The assistant could not finish this turn.",
            code: runError
              ? "turn_failed"
              : modelResponseError
                ? "model_response_error"
                : "empty_assistant_response",
          },
          { status: 502 },
        );
      }
      if (turnFailed) {
        const failureReason = runError
          ? runError instanceof Error
            ? runError.name
            : "unknown error"
          : modelResponseError
            ? `model response ${modelResponseError}`
            : "empty assistant response";
        console.error(`[teacherhub-ai] post-write turn failed (${failureReason})`);
      }
      return Response.json(response);
    });
  };
}

export const aiChatHandler = createAiChatHandler();
