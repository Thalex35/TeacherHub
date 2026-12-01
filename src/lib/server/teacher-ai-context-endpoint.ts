import { z } from "zod";

import type { AuthenticatedCalendarRequest } from "./calendar-event-endpoint.ts";
import { CalendarEventEndpointError } from "./calendar-event-endpoint.ts";
import { hashTeacherAiPayload, verifyTeacherAiConfirmation } from "./teacher-ai-confirmation.ts";

const memoryCreateSchema = z
  .object({
    operation: z.literal("create"),
    category: z.enum(["preference", "project"]),
    title: z.string().trim().min(1).max(120),
    content: z.string().trim().min(1).max(2000),
  })
  .strict();

const memoryUpdateSchema = z
  .object({
    operation: z.literal("update"),
    id: z.string().uuid(),
    category: z.enum(["preference", "project"]).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    content: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();

const memoryDeleteSchema = z
  .object({
    operation: z.literal("delete"),
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(120),
  })
  .strict();

const memoryOperationSchema = z
  .discriminatedUnion("operation", [memoryCreateSchema, memoryUpdateSchema, memoryDeleteSchema])
  .refine(
    (value) =>
      value.operation !== "update" ||
      value.category !== undefined ||
      value.title !== undefined ||
      value.content !== undefined,
  );

type MemoryOperation = z.infer<typeof memoryOperationSchema>;

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: message, code }, { status });
}

function isMemoryRecord(value: unknown): value is {
  id: string;
  category: "preference" | "project";
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "category" in value &&
    (value.category === "preference" || value.category === "project") &&
    "title" in value &&
    typeof value.title === "string" &&
    "content" in value &&
    typeof value.content === "string" &&
    "created_at" in value &&
    typeof value.created_at === "string" &&
    "updated_at" in value &&
    typeof value.updated_at === "string"
  );
}

async function findAuditRecord(context: AuthenticatedCalendarRequest, idempotencyKey: string) {
  const { data, error } = await context.supabase
    .from("teacher_ai_operation_audit")
    .select("idempotency_key,tool_name,operation,payload_hash,target_id,status")
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  if (error) throw new Error("The assistant operation history could not be loaded.");
  return data;
}

async function replayAuditRecord(
  context: AuthenticatedCalendarRequest,
  audit: NonNullable<Awaited<ReturnType<typeof findAuditRecord>>>,
  payloadHash: string,
): Promise<Response> {
  if (audit.tool_name !== "manage_teacher_memory" || audit.payload_hash !== payloadHash) {
    return jsonError(409, "idempotency_conflict", "This assistant operation key was already used.");
  }
  if (audit.status !== "succeeded") {
    return jsonError(
      409,
      audit.status === "started" ? "operation_in_progress" : "operation_failed",
      "The earlier memory operation did not complete. Confirm a new request to try again.",
    );
  }
  if (audit.operation === "delete") return Response.json({ deleted: true });
  if (!audit.target_id) {
    return jsonError(
      503,
      "operation_result_unavailable",
      "The saved memory result is unavailable.",
    );
  }
  const { data, error } = await context.supabase
    .from("teacher_ai_memories")
    .select("id,category,title,content,created_at,updated_at")
    .eq("id", audit.target_id)
    .maybeSingle();
  if (error) throw new Error("The saved assistant memory could not be loaded.");
  if (!isMemoryRecord(data)) {
    return jsonError(404, "memory_not_found", "The saved teacher memory no longer exists.");
  }
  return Response.json({ memory: data, dataChanged: false });
}

async function startAuditRecord(
  context: AuthenticatedCalendarRequest,
  operation: MemoryOperation,
  idempotencyKey: string,
  payloadHash: string,
): Promise<boolean> {
  const { error } = await context.supabase.from("teacher_ai_operation_audit").insert({
    idempotency_key: idempotencyKey,
    tool_name: "manage_teacher_memory",
    operation: operation.operation,
    payload_hash: payloadHash,
    status: "started",
  });
  if (error?.code === "23505") return false;
  if (error) throw new Error("The assistant operation could not be audited.");
  return true;
}

async function updateAuditStatus(
  context: AuthenticatedCalendarRequest,
  idempotencyKey: string,
  status: "succeeded" | "failed",
  targetId?: string | null,
): Promise<void> {
  const { data, error } = await context.supabase
    .from("teacher_ai_operation_audit")
    .update({
      status,
      ...(targetId !== undefined ? { target_id: targetId } : {}),
    })
    .eq("idempotency_key", idempotencyKey)
    .select("id")
    .maybeSingle();
  if (error || !data) throw new Error("The assistant operation status could not be recorded.");
}

async function applyMemoryOperation(
  context: AuthenticatedCalendarRequest,
  operation: MemoryOperation,
  idempotencyKey: string,
): Promise<{ memory?: unknown; deleted?: true; memoryId: string | null }> {
  if (operation.operation === "create") {
    const { data, error } = await context.supabase
      .from("teacher_ai_memories")
      .upsert(
        {
          category: operation.category,
          title: operation.title,
          content: operation.content,
          idempotency_key: idempotencyKey,
        },
        { onConflict: "owner_id,idempotency_key", ignoreDuplicates: true },
      )
      .select("id,category,title,content,created_at,updated_at")
      .maybeSingle();
    if (error) throw new Error("The teacher memory could not be saved.");
    if (data) return { memory: data, memoryId: data.id };

    const { data: existing, error: existingError } = await context.supabase
      .from("teacher_ai_memories")
      .select("id,category,title,content,created_at,updated_at")
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();
    if (existingError) throw new Error("The existing teacher memory could not be loaded.");
    if (!isMemoryRecord(existing)) {
      throw new Error("The existing teacher memory could not be verified.");
    }
    if (
      existing.category !== operation.category ||
      existing.title !== operation.title ||
      existing.content !== operation.content
    ) {
      throw new Error("The idempotency key is already associated with a different memory.");
    }
    return { memory: existing, memoryId: existing.id };
  }

  if (operation.operation === "update") {
    const updates = {
      ...(operation.category !== undefined ? { category: operation.category } : {}),
      ...(operation.title !== undefined ? { title: operation.title } : {}),
      ...(operation.content !== undefined ? { content: operation.content } : {}),
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await context.supabase
      .from("teacher_ai_memories")
      .update(updates)
      .eq("id", operation.id)
      .select("id,category,title,content,created_at,updated_at")
      .maybeSingle();
    if (error) throw new Error("The teacher memory could not be updated.");
    if (!isMemoryRecord(data)) {
      return {
        memory: jsonError(404, "memory_not_found", "The teacher memory was not found."),
        memoryId: null,
      };
    }
    return { memory: data, memoryId: data.id };
  }

  const { data, error } = await context.supabase
    .from("teacher_ai_memories")
    .delete()
    .eq("id", operation.id)
    .eq("title", operation.title)
    .select("id")
    .maybeSingle();
  if (error) throw new Error("The teacher memory could not be deleted.");
  if (!data) {
    return {
      memory: jsonError(404, "memory_not_found", "The teacher memory was not found."),
      memoryId: null,
    };
  }
  return { deleted: true, memoryId: data.id };
}

export type TeacherAiContextEndpointDependencies = {
  authenticate: (request: Request) => Promise<AuthenticatedCalendarRequest>;
  confirmationSecret: string | undefined;
};

export function createTeacherAiContextGetHandler(
  dependencies: TeacherAiContextEndpointDependencies,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== "GET") {
      return jsonError(405, "method_not_allowed", "Use GET to search assistant context.");
    }

    try {
      const context = await dependencies.authenticate(request);
      const url = new URL(request.url);
      const query = url.searchParams.get("query")?.trim() ?? "";
      const source = url.searchParams.get("source") ?? "all";
      if (!["all", "memories", "conversations"].includes(source)) {
        return jsonError(400, "invalid_source", "Choose memories, conversations, or all.");
      }
      if (query.length > 300) {
        return jsonError(400, "query_too_long", "Search queries may not exceed 300 characters.");
      }
      if (!query && source === "conversations") {
        return jsonError(400, "query_required", "Enter a search term for conversations.");
      }

      let memories: unknown[] = [];
      if (source !== "conversations") {
        const memoriesQuery = context.supabase
          .from("teacher_ai_memories")
          .select("id,category,title,content,created_at,updated_at")
          .order("updated_at", { ascending: false })
          .limit(8);
        const { data, error } = query
          ? await memoriesQuery.textSearch("search_vector", query, {
              config: "simple",
              type: "websearch",
            })
          : await memoriesQuery;
        if (error) throw new Error("Teacher memories could not be searched.");
        memories = data ?? [];
      }

      let conversations: unknown[] = [];
      if (query && (source === "all" || source === "conversations")) {
        const { data, error } = await context.supabase.rpc("search_teacher_ai_conversations", {
          search_query: query,
          result_limit: 8,
        });
        if (error) throw new Error("Conversation history could not be searched.");
        conversations = data ?? [];
      }

      return Response.json({
        memories,
        conversations: source === "memories" ? [] : conversations,
      });
    } catch (error) {
      if (error instanceof CalendarEventEndpointError) {
        return jsonError(error.status, error.code, error.message);
      }
      console.error(
        `[teacher-ai-context] search failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
      return jsonError(
        503,
        "context_search_unavailable",
        "Assistant context could not be searched.",
      );
    }
  };
}

export function createTeacherAiContextPostHandler(
  dependencies: TeacherAiContextEndpointDependencies,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== "POST") {
      return jsonError(405, "method_not_allowed", "Use POST to manage teacher memories.");
    }
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
      return jsonError(415, "unsupported_media_type", "Send the memory change as JSON.");
    }

    let body: string;
    try {
      body = await request.text();
    } catch {
      return jsonError(400, "invalid_body", "The memory request body could not be read.");
    }
    if (new TextEncoder().encode(body).byteLength > 8_192) {
      return jsonError(413, "request_too_large", "The memory change is too large.");
    }

    let rawInput: unknown;
    try {
      rawInput = JSON.parse(body);
    } catch {
      return jsonError(400, "invalid_json", "The memory request must be valid JSON.");
    }
    const parsedInput = memoryOperationSchema.safeParse(rawInput);
    if (!parsedInput.success) {
      return jsonError(400, "invalid_memory_change", "The requested memory change is invalid.");
    }

    let context: AuthenticatedCalendarRequest | undefined;
    let idempotencyKey: string | undefined;
    let auditStarted = false;
    try {
      context = await dependencies.authenticate(request);
      idempotencyKey = request.headers.get("idempotency-key") ?? undefined;
      if (!idempotencyKey || !/^[a-f0-9]{64}$/.test(idempotencyKey)) {
        return jsonError(400, "invalid_idempotency_key", "A valid idempotency key is required.");
      }
      if (
        !(await verifyTeacherAiConfirmation(
          dependencies.confirmationSecret,
          request.headers.get("x-teacherhub-ai-confirmation"),
          context.userId,
          "manage_teacher_memory",
          idempotencyKey,
          parsedInput.data,
        ))
      ) {
        return jsonError(
          403,
          "confirmation_required",
          "A confirmed assistant request is required to change teacher memory.",
        );
      }

      const payloadHash = await hashTeacherAiPayload(parsedInput.data);
      const existingAudit = await findAuditRecord(context, idempotencyKey);
      if (existingAudit) return replayAuditRecord(context, existingAudit, payloadHash);

      const auditCreated = await startAuditRecord(
        context,
        parsedInput.data,
        idempotencyKey,
        payloadHash,
      );
      if (!auditCreated) {
        const concurrentAudit = await findAuditRecord(context, idempotencyKey);
        if (concurrentAudit) return replayAuditRecord(context, concurrentAudit, payloadHash);
        throw new Error("The assistant operation could not be audited.");
      }
      auditStarted = true;
      const result = await applyMemoryOperation(context, parsedInput.data, idempotencyKey);
      if (result.memory instanceof Response) {
        await updateAuditStatus(context, idempotencyKey, "failed");
        auditStarted = false;
        return result.memory;
      }
      await updateAuditStatus(context, idempotencyKey, "succeeded", result.memoryId);
      auditStarted = false;
      if (result.deleted) return Response.json({ deleted: true });
      return Response.json({ memory: result.memory, dataChanged: true });
    } catch (error) {
      if (context && idempotencyKey && auditStarted) {
        try {
          await updateAuditStatus(context, idempotencyKey, "failed");
        } catch (auditError) {
          console.error(
            `[teacher-ai-context] audit update failed (${auditError instanceof Error ? auditError.name : "unknown error"})`,
          );
        }
      }
      if (error instanceof CalendarEventEndpointError) {
        return jsonError(error.status, error.code, error.message);
      }
      console.error(
        `[teacher-ai-context] memory change failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
      return jsonError(
        503,
        "memory_change_unavailable",
        "The teacher memory could not be changed.",
      );
    }
  };
}
