import { FunctionTool } from "@google/adk";
import { createHash } from "node:crypto";
import { z } from "zod";
import { signTeacherAiConfirmation } from "../../src/lib/server/teacher-ai-confirmation.ts";

export type ManageTeacherHubAssessmentsOptions = {
  accessToken?: string | undefined;
  userId?: string | undefined;
  teacherHubBaseUrl?: string | undefined;
  confirmationSecret?: string | undefined;
  fetchImplementation?: typeof fetch;
};

const namedRow = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(120),
  })
  .strict();

const classRow = namedRow.extend({ section: z.string().max(64).nullable().optional() }).strict();
const gradeRow = z
  .object({
    first_name: z.string().trim().min(1).max(120),
    last_name: z.string().trim().max(120),
    class_name: z.string().trim().min(1).max(120),
    score: z
      .number()
      .finite()
      .min(0)
      .max(1_000)
      .refine((value) => Number(value.toFixed(2)) === value),
  })
  .strict();

const createEvaluationParameters = z
  .object({
    operation: z.literal("create_evaluation"),
    class: classRow,
    evaluation_type: namedRow,
    period: namedRow.nullable().optional(),
    unit: namedRow.nullable().optional(),
    title: z.string().trim().min(1).max(200),
    description: z.string().max(1_200).nullable().optional(),
    instructions: z.string().max(1_200).nullable().optional(),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    max_grade: z
      .number()
      .finite()
      .min(0)
      .refine((value) => value > 0, "Must be greater than zero.")
      .max(1_000),
    weight: z
      .number()
      .finite()
      .min(0)
      .refine((value) => value > 0, "Must be greater than zero.")
      .max(1_000)
      .default(1),
  })
  .strict();

const importGradesParameters = z
  .object({
    operation: z.literal("import_grades"),
    class: classRow,
    assessment: namedRow,
    rows: z.array(gradeRow).min(1).max(100),
  })
  .strict();

type ToolConfiguration<T extends z.ZodObject<z.ZodRawShape>> = {
  name: "create_teacherhub_evaluation" | "import_teacherhub_grades";
  description: string;
  parameters: T;
  options: ManageTeacherHubAssessmentsOptions;
  preview: (action: z.infer<T>) => { title: string; summary: string };
};

type ToolRunRequest<T extends z.ZodObject<z.ZodRawShape>> = Parameters<
  FunctionTool<T>["runAsync"]
>[0];

class ConfirmationGatedAssessmentTool<
  T extends z.ZodObject<z.ZodRawShape>,
> extends FunctionTool<T> {
  private readonly config: ToolConfiguration<T>;

  constructor(config: ToolConfiguration<T>) {
    const fetchImplementation = config.options.fetchImplementation ?? fetch;
    super({
      name: config.name,
      description: config.description,
      parameters: config.parameters,
      execute: async (action, toolContext) => {
        const { accessToken, userId, teacherHubBaseUrl, confirmationSecret } = config.options;
        if (!accessToken || !userId || !teacherHubBaseUrl || !confirmationSecret) {
          throw new Error("An authenticated TeacherHub request context is required.");
        }
        if (!toolContext?.functionCallId) {
          throw new Error("The TeacherHub assessment action has no idempotency context.");
        }

        const idempotencyKey = createHash("sha256")
          .update(`${userId}:${toolContext.functionCallId}`)
          .digest("hex");
        const confirmation = await signTeacherAiConfirmation(
          confirmationSecret,
          userId,
          config.name,
          idempotencyKey,
          action,
        );
        const endpoint = new URL("/api/ai/teacher-assessments", teacherHubBaseUrl);
        const isLocalHttp =
          endpoint.protocol === "http:" && ["localhost", "127.0.0.1"].includes(endpoint.hostname);
        if (endpoint.protocol !== "https:" && !isLocalHttp) {
          throw new Error("The TeacherHub assessment endpoint must use HTTPS.");
        }

        const response = await fetchImplementation(endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
            "x-teacherhub-ai-confirmation": confirmation,
          },
          body: JSON.stringify(action),
        });
        const result: unknown = await response.json();
        if (!response.ok) {
          const message =
            typeof result === "object" &&
            result !== null &&
            "error" in result &&
            typeof result.error === "string"
              ? result.error
              : "TeacherHub could not save this change.";
          throw new Error(message);
        }
        return result;
      },
    });
    this.config = config;
  }

  override async checkRequireConfirmation(): Promise<boolean> {
    const { accessToken, userId, teacherHubBaseUrl, confirmationSecret } = this.config.options;
    return Boolean(accessToken && userId && teacherHubBaseUrl && confirmationSecret);
  }

  override async runAsync(request: ToolRunRequest<T>): Promise<unknown> {
    const action = this.config.parameters.parse(request.args);
    if (!(await this.checkRequireConfirmation())) return super.runAsync(request);

    const confirmation = request.toolContext.toolConfirmation;
    if (!confirmation) {
      const preview = this.config.preview(action);
      request.toolContext.requestConfirmation({
        hint: `${preview.title}\n${preview.summary}\nSave this change to TeacherHub?`,
        payload: { change: preview },
      });
      request.toolContext.actions.skipSummarization = true;
      return { confirmation_required: true };
    }
    if (!confirmation.confirmed) {
      return { error: "The teacher declined to save this TeacherHub change." };
    }
    return super.runAsync(request);
  }
}

function previewEvaluation(action: z.infer<typeof createEvaluationParameters>): {
  title: string;
  summary: string;
} {
  return {
    title: "Create evaluation",
    summary: [
      `Title: ${action.title}`,
      `Class: ${action.class.name}${action.class.section ? ` ${action.class.section}` : ""}`,
      `Type: ${action.evaluation_type.name}`,
      `Academic period: ${action.period?.name ?? "None"}`,
      `Unit: ${action.unit?.name ?? "None"}`,
      `Date: ${action.date ?? new Date().toISOString().slice(0, 10)}`,
      `Maximum grade: ${action.max_grade}`,
      `Weight: ${action.weight}`,
      ...(action.description ? [`Description: ${action.description}`] : []),
      ...(action.instructions ? [`Instructions: ${action.instructions}`] : []),
    ].join("\n"),
  };
}

function previewGrades(action: z.infer<typeof importGradesParameters>): {
  title: string;
  summary: string;
} {
  return {
    title: "Import grades",
    summary: [
      `Evaluation: ${action.assessment.name}`,
      `Class: ${action.class.name}${action.class.section ? ` ${action.class.section}` : ""}`,
      `Students: ${action.rows.length}`,
      "Existing grades for these students will be replaced.",
      ...action.rows.map(
        (row) => `${row.first_name} ${row.last_name}`.trim() + ` (${row.class_name}): ${row.score}`,
      ),
    ].join("\n"),
  };
}

export function createTeacherHubEvaluationTool(
  options: ManageTeacherHubAssessmentsOptions = {},
): FunctionTool<typeof createEvaluationParameters> {
  return new ConfirmationGatedAssessmentTool({
    name: "create_teacherhub_evaluation",
    description:
      "Create an evaluation in the authenticated teacher's TeacherHub records. First read " +
      "the relevant class, evaluation type, academic period, and curriculum unit. Use exact " +
      "IDs and names returned by TeacherHub. Show the evaluation details and require explicit " +
      "teacher confirmation before saving.",
    parameters: createEvaluationParameters,
    options,
    preview: previewEvaluation,
  });
}

export function createTeacherHubGradeImportTool(
  options: ManageTeacherHubAssessmentsOptions = {},
): FunctionTool<typeof importGradesParameters> {
  return new ConfirmationGatedAssessmentTool({
    name: "import_teacherhub_grades",
    description:
      "Import scores from the teacher's supplied grade document into an existing evaluation. " +
      "First read the class students and evaluations. Match every student exactly by first name, " +
      "last name, and class. For a single-name entry, use an exact first- or last-name match only " +
      "when it identifies one student. Do not skip unmatched students or scores outside the maximum grade. " +
      "Show the complete grade list and require explicit confirmation before saving.",
    parameters: importGradesParameters,
    options,
    preview: previewGrades,
  });
}
