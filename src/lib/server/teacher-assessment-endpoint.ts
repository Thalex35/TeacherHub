import { z } from "zod";

import type { AuthenticatedCalendarRequest } from "./calendar-event-endpoint.ts";
import { CalendarEventEndpointError } from "./calendar-event-endpoint.ts";
import { verifyTeacherAiConfirmation } from "./teacher-ai-confirmation.ts";
import { teacherAssessmentActionSchema } from "../ai/teacher-assessment-contracts.ts";

const MAX_BODY_BYTES = 64_000;

class TeacherAssessmentEndpointError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "TeacherAssessmentEndpointError";
  }
}

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: message, code }, { status });
}

function sameName(left: string, right: string): boolean {
  return (
    left.trim().replace(/\s+/g, " ").toLocaleLowerCase() ===
    right.trim().replace(/\s+/g, " ").toLocaleLowerCase()
  );
}

function classLabel(name: string, section: string | null): string {
  return section ? `${name} ${section}` : name;
}

function validDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export type TeacherAssessmentEndpointDependencies = {
  authenticate: (request: Request) => Promise<AuthenticatedCalendarRequest>;
  confirmationSecret: string | undefined;
};

async function loadClass(
  context: AuthenticatedCalendarRequest,
  actionClass: {
    id: string;
    name: string;
    section: string | null | undefined;
  },
) {
  const { data, error } = await context.supabase
    .from("classes")
    .select("id,name,section,is_active,academic_year_id")
    .eq("id", actionClass.id)
    .maybeSingle();
  if (error) throw new Error("The selected class could not be verified.");
  if (
    !data ||
    !data.is_active ||
    !sameName(data.name, actionClass.name) ||
    (data.section ?? null) !== (actionClass.section ?? null)
  ) {
    throw new TeacherAssessmentEndpointError(
      409,
      "class_changed",
      "The selected class is no longer available. Reload your classes and try again.",
    );
  }
  return data;
}

async function createEvaluation(
  context: AuthenticatedCalendarRequest,
  action: Extract<
    z.infer<typeof teacherAssessmentActionSchema>,
    { operation: "create_evaluation" }
  >,
  idempotencyKey: string,
) {
  const klass = await loadClass(context, {
    ...action.class,
    section: action.class.section ?? null,
  });
  const { data: evaluationType, error: typeError } = await context.supabase
    .from("evaluation_types")
    .select("id,name,is_active")
    .eq("id", action.evaluation_type.id)
    .maybeSingle();
  if (typeError) throw new Error("The evaluation type could not be verified.");
  if (
    !evaluationType ||
    !evaluationType.is_active ||
    !sameName(evaluationType.name, action.evaluation_type.name)
  ) {
    throw new TeacherAssessmentEndpointError(
      409,
      "evaluation_type_changed",
      "The selected evaluation type is no longer available.",
    );
  }

  if (action.period) {
    const { data: period, error } = await context.supabase
      .from("academic_periods")
      .select("id,name,academic_year_id")
      .eq("id", action.period.id)
      .maybeSingle();
    if (error) throw new Error("The academic period could not be verified.");
    if (
      !period ||
      period.academic_year_id !== klass.academic_year_id ||
      !sameName(period.name, action.period.name)
    ) {
      throw new TeacherAssessmentEndpointError(
        409,
        "period_changed",
        "The selected academic period does not belong to this class.",
      );
    }
  }

  if (action.unit) {
    const { data: unit, error } = await context.supabase
      .from("units")
      .select("id,title,class_id")
      .eq("id", action.unit.id)
      .maybeSingle();
    if (error) throw new Error("The curriculum unit could not be verified.");
    if (!unit || unit.class_id !== klass.id || !sameName(unit.title, action.unit.name)) {
      throw new TeacherAssessmentEndpointError(
        409,
        "unit_changed",
        "The selected curriculum unit does not belong to this class.",
      );
    }
  }

  const date = action.date ?? new Date().toISOString().slice(0, 10);
  if (!validDate(date)) {
    throw new TeacherAssessmentEndpointError(
      400,
      "invalid_date",
      "The evaluation date is invalid.",
    );
  }
  const values = {
    class_id: klass.id,
    evaluation_type_id: evaluationType.id,
    period_id: action.period?.id ?? null,
    unit_id: action.unit?.id ?? null,
    title: action.title,
    description: action.description ?? null,
    instructions: action.instructions ?? null,
    date,
    max_grade: action.max_grade,
    weight: action.weight,
    status: "planned",
    ai_tool_call_id: idempotencyKey,
  };
  const { data, error } = await context.supabase
    .from("assessments")
    .upsert(values, { onConflict: "ai_tool_call_id", ignoreDuplicates: true })
    .select("id,title,date,max_grade,weight")
    .maybeSingle();
  if (error) throw new Error("The evaluation could not be saved.");
  if (data) return data;

  const { data: existing, error: existingError } = await context.supabase
    .from("assessments")
    .select("id,title,date,max_grade,weight")
    .eq("ai_tool_call_id", idempotencyKey)
    .maybeSingle();
  if (existingError || !existing) throw new Error("The saved evaluation could not be loaded.");
  return existing;
}

async function importGrades(
  context: AuthenticatedCalendarRequest,
  action: Extract<z.infer<typeof teacherAssessmentActionSchema>, { operation: "import_grades" }>,
) {
  const klass = await loadClass(context, {
    ...action.class,
    section: action.class.section ?? null,
  });
  const { data: assessment, error: assessmentError } = await context.supabase
    .from("assessments")
    .select("id,title,class_id,max_grade")
    .eq("id", action.assessment.id)
    .eq("class_id", klass.id)
    .maybeSingle();
  if (assessmentError) throw new Error("The evaluation could not be verified.");
  if (!assessment || !sameName(assessment.title, action.assessment.name)) {
    throw new TeacherAssessmentEndpointError(
      409,
      "assessment_changed",
      "The selected evaluation was not found in this class.",
    );
  }

  const { data: students, error: studentError } = await context.supabase
    .from("students")
    .select("id,first_name,last_name")
    .eq("class_id", klass.id)
    .limit(500);
  if (studentError) throw new Error("The class student list could not be loaded.");

  const matchedRows = action.rows.map((row) => {
    if (
      !sameName(row.class_name, klass.name) &&
      !sameName(row.class_name, classLabel(klass.name, klass.section))
    ) {
      throw new TeacherAssessmentEndpointError(
        400,
        "grade_class_mismatch",
        `Class "${row.class_name}" does not match ${classLabel(klass.name, klass.section)}.`,
      );
    }
    if (row.score > assessment.max_grade) {
      throw new TeacherAssessmentEndpointError(
        400,
        "grade_exceeds_maximum",
        `A score exceeds the evaluation maximum of ${assessment.max_grade}.`,
      );
    }
    const matches = (students ?? []).filter((student) =>
      row.last_name
        ? sameName(
            `${student.first_name} ${student.last_name}`,
            `${row.first_name} ${row.last_name}`,
          )
        : sameName(student.first_name, row.first_name) ||
          sameName(student.last_name, row.first_name),
    );
    const studentName = `${row.first_name} ${row.last_name}`.trim();
    if (matches.length !== 1) {
      throw new TeacherAssessmentEndpointError(
        matches.length ? 409 : 404,
        matches.length ? "student_ambiguous" : "student_not_found",
        matches.length
          ? `More than one student matches ${studentName} in this class.`
          : `No student matches ${studentName} in this class.`,
      );
    }
    return { assessment_id: assessment.id, student_id: matches[0]!.id, score: row.score };
  });

  if (new Set(matchedRows.map((row) => row.student_id)).size !== matchedRows.length) {
    throw new TeacherAssessmentEndpointError(
      400,
      "duplicate_grade_rows",
      "The document contains more than one grade row for the same student.",
    );
  }
  const { error } = await context.supabase
    .from("grades")
    .upsert(matchedRows, { onConflict: "assessment_id,student_id" });
  if (error) throw new Error("The grades could not be saved.");
  return { imported: matchedRows.length, assessment: assessment.title };
}

export function createTeacherAssessmentPostHandler(
  dependencies: TeacherAssessmentEndpointDependencies,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== "POST") {
      return jsonError(
        405,
        "method_not_allowed",
        "Use POST to save TeacherHub evaluations or grades.",
      );
    }

    try {
      const context = await dependencies.authenticate(request);
      let body: string;
      try {
        body = await request.text();
      } catch {
        return jsonError(400, "invalid_body", "The request body could not be read.");
      }
      if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) {
        return jsonError(413, "request_too_large", "The evaluation request is too large.");
      }

      let rawAction: unknown;
      try {
        rawAction = JSON.parse(body);
      } catch {
        return jsonError(400, "invalid_json", "The request body must be valid JSON.");
      }
      const parsed = teacherAssessmentActionSchema.safeParse(rawAction);
      if (!parsed.success) {
        return jsonError(400, "invalid_request", "The evaluation or grade data is invalid.");
      }

      const idempotencyKey = request.headers.get("idempotency-key") ?? "";
      if (!/^[a-f0-9]{64}$/.test(idempotencyKey)) {
        return jsonError(
          400,
          "invalid_idempotency_key",
          "The approved action could not be verified.",
        );
      }
      const validConfirmation = await verifyTeacherAiConfirmation(
        dependencies.confirmationSecret,
        request.headers.get("x-teacherhub-ai-confirmation"),
        context.userId,
        parsed.data.operation === "create_evaluation"
          ? "create_teacherhub_evaluation"
          : "import_teacherhub_grades",
        idempotencyKey,
        parsed.data,
      );
      if (!validConfirmation) {
        return jsonError(403, "confirmation_required", "Teacher confirmation is required.");
      }

      const result =
        parsed.data.operation === "create_evaluation"
          ? await createEvaluation(context, parsed.data, idempotencyKey)
          : await importGrades(context, parsed.data);
      return Response.json({ dataChanged: true, operation: parsed.data.operation, result });
    } catch (error) {
      if (error instanceof CalendarEventEndpointError) {
        return jsonError(error.status, error.code, error.message);
      }
      if (error instanceof TeacherAssessmentEndpointError) {
        return jsonError(error.status, error.code, error.message);
      }
      console.error(
        `[teacher-assessment] request failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
      return jsonError(
        503,
        "teacher_assessment_unavailable",
        "TeacherHub could not save this change.",
      );
    }
  };
}
