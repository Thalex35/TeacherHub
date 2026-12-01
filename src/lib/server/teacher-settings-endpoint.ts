import type { AuthenticatedCalendarRequest } from "./calendar-event-endpoint.ts";
import { CalendarEventEndpointError } from "./calendar-event-endpoint.ts";
import {
  teacherSettingsChangeSchema,
  type TeacherSettingsChange,
} from "../ai/teacher-settings-contracts.ts";
import { hashTeacherAiPayload, verifyTeacherAiConfirmation } from "./teacher-ai-confirmation.ts";

const MAX_BODY_BYTES = 16_384;

class TeacherSettingsEndpointError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "TeacherSettingsEndpointError";
  }
}

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: message, code }, { status });
}

function sameName(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
}

async function findAcademicYearByName(context: AuthenticatedCalendarRequest, name: string) {
  const { data, error } = await context.supabase
    .from("academic_years")
    .select("id,name,start_date,end_date")
    .limit(100);
  if (error) throw new Error("Academic years could not be loaded.");
  const matches = (data ?? []).filter((year) => sameName(year.name, name));
  if (matches.length === 0) {
    throw new TeacherSettingsEndpointError(
      404,
      "academic_year_not_found",
      "No academic year matches that name.",
    );
  }
  if (matches.length > 1) {
    throw new TeacherSettingsEndpointError(
      409,
      "academic_year_ambiguous",
      "More than one academic year matches that name.",
    );
  }
  return matches[0]!;
}

async function findAcademicPeriodByName(context: AuthenticatedCalendarRequest, name: string) {
  const { data, error } = await context.supabase
    .from("academic_periods")
    .select("id,name,academic_year_id")
    .limit(100);
  if (error) throw new Error("Academic periods could not be loaded.");
  const matches = (data ?? []).filter((period) => sameName(period.name, name));
  if (matches.length === 0) {
    throw new TeacherSettingsEndpointError(
      404,
      "academic_period_not_found",
      "No academic period matches that name.",
    );
  }
  if (matches.length > 1) {
    throw new TeacherSettingsEndpointError(
      409,
      "academic_period_ambiguous",
      "More than one academic period matches that name. Specify the year as well.",
    );
  }
  return matches[0]!;
}

async function updateSchoolSettings(
  context: AuthenticatedCalendarRequest,
  change: Extract<TeacherSettingsChange, { operation: "update_school_settings" }>,
): Promise<void> {
  const { current_year_name, current_period_name, ...values } = change.values;
  const { data: current, error: currentError } = await context.supabase
    .from("app_settings")
    .select("id,current_year_id,current_period_id")
    .maybeSingle();
  if (currentError) throw new Error("School settings could not be loaded.");
  if (!current) {
    throw new TeacherSettingsEndpointError(
      404,
      "settings_not_found",
      "School settings were not found.",
    );
  }

  const updates: Record<string, unknown> = { ...values };
  let yearId: string | null | undefined;
  let periodId: string | null | undefined;

  if (current_year_name !== undefined) {
    if (current_year_name === null) {
      yearId = null;
      if (current_period_name === undefined) periodId = null;
    } else {
      yearId = (await findAcademicYearByName(context, current_year_name)).id;
    }
  }

  if (current_period_name !== undefined) {
    if (current_period_name === null) {
      periodId = null;
    } else {
      const period = await findAcademicPeriodByName(context, current_period_name);
      if (yearId !== undefined && yearId !== period.academic_year_id) {
        throw new TeacherSettingsEndpointError(
          400,
          "period_year_mismatch",
          "The selected academic period does not belong to the selected academic year.",
        );
      }
      yearId ??= period.academic_year_id;
      periodId = period.id;
    }
  }

  if (
    yearId !== undefined &&
    yearId !== null &&
    periodId === undefined &&
    current.current_period_id
  ) {
    const { data: existingPeriod, error: periodError } = await context.supabase
      .from("academic_periods")
      .select("academic_year_id")
      .eq("id", current.current_period_id)
      .maybeSingle();
    if (periodError) throw new Error("The current academic period could not be loaded.");
    if (existingPeriod && existingPeriod.academic_year_id !== yearId) periodId = null;
  }

  if (yearId !== undefined) updates["current_year_id"] = yearId;
  if (periodId !== undefined) updates["current_period_id"] = periodId;
  const { error } = await context.supabase
    .from("app_settings")
    .update(updates as never)
    .eq("id", current.id);
  if (error) throw new Error("School settings could not be saved.");
}

async function applyGradeWeights(
  context: AuthenticatedCalendarRequest,
  change: Extract<TeacherSettingsChange, { operation: "set_grade_weights" }>,
): Promise<void> {
  const { data: activeTypes, error: typesError } = await context.supabase
    .from("evaluation_types")
    .select("id,name")
    .eq("is_active", true);
  if (typesError) throw new Error("Evaluation types could not be loaded.");

  const requested = new Map(
    change.weights.map((item) => [item.evaluation_type.id, item.evaluation_type.name]),
  );
  if (
    (activeTypes ?? []).length !== requested.size ||
    (activeTypes ?? []).some((type) => !requested.has(type.id))
  ) {
    throw new TeacherSettingsEndpointError(
      400,
      "incomplete_grade_weights",
      "Include a weight for every active evaluation type.",
    );
  }
  for (const weight of change.weights) {
    const matchedType = (activeTypes ?? []).find((type) => type.id === weight.evaluation_type.id);
    if (!matchedType || !sameName(matchedType.name, weight.evaluation_type.name)) {
      throw new TeacherSettingsEndpointError(
        400,
        "evaluation_type_mismatch",
        "An evaluation type no longer matches the requested change. Reload the grading settings.",
      );
    }
  }

  if (change.period) {
    const { data: period, error: periodError } = await context.supabase
      .from("academic_periods")
      .select("id,name")
      .eq("id", change.period.id)
      .maybeSingle();
    if (periodError) throw new Error("The academic period could not be loaded.");
    if (!period || !sameName(period.name, change.period.name)) {
      throw new TeacherSettingsEndpointError(
        400,
        "period_mismatch",
        "The academic period no longer matches the requested change.",
      );
    }
  }

  const rows = change.weights.map((item) => ({
    period_id: change.period?.id ?? null,
    evaluation_type_id: item.evaluation_type.id,
    weight: item.weight,
  }));
  const { error } = await context.supabase.from("grade_weights").upsert(rows, {
    onConflict: "period_id,evaluation_type_id",
  });
  if (error) throw new Error("Grading weights could not be saved.");
}

async function applySettingsChange(
  context: AuthenticatedCalendarRequest,
  change: TeacherSettingsChange,
): Promise<void> {
  if (change.operation === "update_school_settings") {
    await updateSchoolSettings(context, change);
    return;
  }
  if (change.operation === "update_profile_name") {
    const { error } = await context.supabase.rpc("update_my_profile_name", {
      next_full_name: change.full_name,
    });
    if (error) throw new Error("Your profile name could not be updated.");
    return;
  }
  if (change.operation === "set_grade_weights") {
    await applyGradeWeights(context, change);
    return;
  }
  if (change.operation === "create_subject") {
    const { error } = await context.supabase.from("subjects").insert({
      name: change.name,
      code: change.code || null,
      color: "#2563eb",
      is_active: true,
    });
    if (error) throw new Error("The subject could not be created.");
    return;
  }
  if (change.operation === "delete_subject") {
    const { data: subject, error: lookupError } = await context.supabase
      .from("subjects")
      .select("id,name")
      .eq("id", change.subject.id)
      .maybeSingle();
    if (lookupError) throw new Error("The subject could not be loaded.");
    if (!subject || !sameName(subject.name, change.subject.name)) {
      throw new TeacherSettingsEndpointError(
        404,
        "subject_not_found",
        "The subject was not found.",
      );
    }
    const { error } = await context.supabase.from("subjects").delete().eq("id", subject.id);
    if (error) {
      if (error.code === "23503") {
        throw new TeacherSettingsEndpointError(
          409,
          "subject_in_use",
          "This subject is used by existing records and cannot be deleted.",
        );
      }
      throw new Error("The subject could not be deleted.");
    }
    return;
  }
  if (change.operation === "create_evaluation_type") {
    const code =
      change.code ??
      change.name
        .toLocaleLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    if (!code) {
      throw new TeacherSettingsEndpointError(
        400,
        "invalid_evaluation_type",
        "A valid evaluation type code could not be generated from that name.",
      );
    }
    const { error } = await context.supabase.from("evaluation_types").insert({
      name: change.name,
      code,
      is_active: true,
      is_system: false,
    });
    if (error) throw new Error("The evaluation type could not be created.");
    return;
  }
  if (change.operation === "delete_evaluation_type") {
    const { data: evaluationType, error: lookupError } = await context.supabase
      .from("evaluation_types")
      .select("id,name,is_system")
      .eq("id", change.evaluation_type.id)
      .maybeSingle();
    if (lookupError) throw new Error("The evaluation type could not be loaded.");
    if (!evaluationType || !sameName(evaluationType.name, change.evaluation_type.name)) {
      throw new TeacherSettingsEndpointError(
        404,
        "evaluation_type_not_found",
        "The evaluation type was not found.",
      );
    }
    if (evaluationType.is_system) {
      throw new TeacherSettingsEndpointError(
        403,
        "protected_evaluation_type",
        "Built-in evaluation types cannot be deleted.",
      );
    }
    const { error } = await context.supabase
      .from("evaluation_types")
      .delete()
      .eq("id", evaluationType.id);
    if (error) {
      if (error.code === "23503") {
        throw new TeacherSettingsEndpointError(
          409,
          "evaluation_type_in_use",
          "This evaluation type is used by existing records and cannot be deleted.",
        );
      }
      throw new Error("The evaluation type could not be deleted.");
    }
    return;
  }
  if (change.operation === "create_academic_year") {
    const { error } = await context.supabase.from("academic_years").insert({
      name: change.name,
      start_date: change.start_date,
      end_date: change.end_date,
      is_active: true,
      is_current: false,
    });
    if (error) throw new Error("The academic year could not be created.");
    return;
  }

  const { data: academicYear, error: academicYearError } = await context.supabase
    .from("academic_years")
    .select("id,name,start_date,end_date")
    .eq("id", change.academic_year.id)
    .maybeSingle();
  if (academicYearError) throw new Error("The academic year could not be loaded.");
  if (!academicYear || !sameName(academicYear.name, change.academic_year.name)) {
    throw new TeacherSettingsEndpointError(
      400,
      "academic_year_mismatch",
      "The academic year no longer matches the requested change.",
    );
  }
  if (change.start_date < academicYear.start_date || change.end_date > academicYear.end_date) {
    throw new TeacherSettingsEndpointError(
      400,
      "period_outside_year",
      "The academic period must fall within its academic year.",
    );
  }
  const { count, error: countError } = await context.supabase
    .from("academic_periods")
    .select("id", { count: "exact", head: true })
    .eq("academic_year_id", academicYear.id);
  if (countError) throw new Error("Academic periods could not be counted.");
  const { error } = await context.supabase.from("academic_periods").insert({
    name: change.name,
    academic_year_id: academicYear.id,
    start_date: change.start_date,
    end_date: change.end_date,
    sort_order: (count ?? 0) + 1,
  });
  if (error) throw new Error("The academic period could not be created.");
}

export type TeacherSettingsEndpointDependencies = {
  authenticate: (request: Request) => Promise<AuthenticatedCalendarRequest>;
  confirmationSecret: string | undefined;
};

async function findTeacherSettingsAudit(
  context: AuthenticatedCalendarRequest,
  idempotencyKey: string,
) {
  const { data, error } = await context.supabase
    .from("teacher_ai_operation_audit")
    .select("tool_name,operation,payload_hash,status")
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  if (error) throw new Error("The assistant operation history could not be loaded.");
  return data;
}

function replayTeacherSettingsAudit(
  audit: NonNullable<Awaited<ReturnType<typeof findTeacherSettingsAudit>>>,
  payloadHash: string,
): Response {
  if (audit.tool_name !== "manage_teacherhub_settings" || audit.payload_hash !== payloadHash) {
    return jsonError(409, "idempotency_conflict", "This assistant operation key was already used.");
  }
  if (audit.status === "succeeded") {
    return Response.json({ dataChanged: false, operation: audit.operation });
  }
  return jsonError(
    409,
    audit.status === "started" ? "operation_in_progress" : "operation_failed",
    "The earlier settings operation did not complete. Confirm a new request to try again.",
  );
}

export function createTeacherSettingsPostHandler(
  dependencies: TeacherSettingsEndpointDependencies,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== "POST") {
      return jsonError(405, "method_not_allowed", "Use POST to change TeacherHub settings.");
    }
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
      return jsonError(415, "unsupported_media_type", "Send the settings change as JSON.");
    }

    let body: string;
    try {
      body = await request.text();
    } catch {
      return jsonError(400, "invalid_body", "The settings request body could not be read.");
    }
    if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) {
      return jsonError(413, "request_too_large", "The settings change is too large.");
    }

    let rawInput: unknown;
    try {
      rawInput = JSON.parse(body);
    } catch {
      return jsonError(400, "invalid_json", "The settings request must be valid JSON.");
    }
    const parsedInput = teacherSettingsChangeSchema.safeParse(rawInput);
    if (!parsedInput.success) {
      return jsonError(400, "invalid_change", "The requested TeacherHub change is invalid.");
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
          "manage_teacherhub_settings",
          idempotencyKey,
          parsedInput.data,
        ))
      ) {
        return jsonError(
          403,
          "confirmation_required",
          "A confirmed assistant request is required to change TeacherHub settings.",
        );
      }

      const payloadHash = await hashTeacherAiPayload(parsedInput.data);
      const existingAudit = await findTeacherSettingsAudit(context, idempotencyKey);
      if (existingAudit) return replayTeacherSettingsAudit(existingAudit, payloadHash);

      const { error: auditInsertError } = await context.supabase
        .from("teacher_ai_operation_audit")
        .insert({
          idempotency_key: idempotencyKey,
          tool_name: "manage_teacherhub_settings",
          operation: parsedInput.data.operation,
          payload_hash: payloadHash,
          status: "started",
        });
      if (auditInsertError) {
        if (auditInsertError.code === "23505") {
          const concurrentAudit = await findTeacherSettingsAudit(context, idempotencyKey);
          if (concurrentAudit) return replayTeacherSettingsAudit(concurrentAudit, payloadHash);
        }
        throw new Error("The settings operation could not be recorded.");
      }
      auditStarted = true;

      await applySettingsChange(context, parsedInput.data);
      const { data: completedAudit, error: completionError } = await context.supabase
        .from("teacher_ai_operation_audit")
        .update({ status: "succeeded" })
        .eq("idempotency_key", idempotencyKey)
        .select("id")
        .maybeSingle();
      if (completionError || !completedAudit) {
        throw new Error("The settings operation result could not be recorded.");
      }
      return Response.json({ dataChanged: true, operation: parsedInput.data.operation });
    } catch (error) {
      if (context && idempotencyKey && auditStarted) {
        try {
          const { error: auditError } = await context.supabase
            .from("teacher_ai_operation_audit")
            .update({ status: "failed" })
            .eq("idempotency_key", idempotencyKey);
          if (auditError) throw auditError;
        } catch (auditError) {
          console.error(
            `[teacher-settings] audit update failed (${auditError instanceof Error ? auditError.name : "unknown error"})`,
          );
        }
      }
      if (error instanceof CalendarEventEndpointError) {
        return jsonError(error.status, error.code, error.message);
      }
      if (error instanceof TeacherSettingsEndpointError) {
        return jsonError(error.status, error.code, error.message);
      }
      console.error(
        `[teacher-settings] request failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
      return jsonError(
        503,
        "teacher_settings_unavailable",
        "TeacherHub could not save that change.",
      );
    }
  };
}
