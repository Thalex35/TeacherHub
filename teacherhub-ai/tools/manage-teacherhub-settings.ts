import { FunctionTool } from "@google/adk";
import { createHash } from "node:crypto";
import {
  teacherSettingsChangeSchema,
  type TeacherSettingsChange,
} from "../../src/lib/ai/teacher-settings-contracts.ts";
import { signTeacherAiConfirmation } from "../../src/lib/server/teacher-ai-confirmation.ts";
import { z } from "zod";

export type ManageTeacherHubSettingsOptions = {
  accessToken?: string | undefined;
  userId?: string | undefined;
  teacherHubBaseUrl?: string | undefined;
  confirmationSecret?: string | undefined;
  fetchImplementation?: typeof fetch;
};

type ChangePreview = {
  title: string;
  summary: string;
};

const parameters = z
  .object({
    change: z
      .record(z.string(), z.unknown())
      .describe(
        "A change object with exactly one valid operation and its fields: update_school_settings {values:{...}}; update_profile_name {full_name}; set_grade_weights {period:{id,name}|null,weights:[{evaluation_type:{id,name},weight}]}; create_subject {name,code?}; delete_subject {subject:{id,name}}; create_evaluation_type {name,code?}; delete_evaluation_type {evaluation_type:{id,name}}; create_academic_year {name,start_date,end_date}; create_academic_period {name,academic_year:{id,name},start_date,end_date}. Use names and IDs from read_teacherhub_data. Never include role or account permissions.",
      ),
  })
  .strict();

function previewChange(change: TeacherSettingsChange): ChangePreview {
  if (change.operation === "update_school_settings") {
    const labels: Record<string, string> = {
      school_name: "School name",
      school_info: "School information",
      teacher_name: "Teacher name",
      default_max_grade: "Maximum grade",
      decimal_precision: "Decimal places",
      allow_grade_override: "Grade override",
      current_year_name: "Current academic year",
      current_period_name: "Current academic period",
    };
    const summary = Object.entries(change.values)
      .map(([key, value]) => `${labels[key] ?? key}: ${value === null ? "None" : String(value)}`)
      .join("\n");
    return { title: "Update school settings", summary };
  }
  if (change.operation === "update_profile_name") {
    return { title: "Update your profile", summary: `Full name: ${change.full_name}` };
  }
  if (change.operation === "set_grade_weights") {
    const period = change.period?.name ?? "Default grading weights";
    const weights = change.weights
      .map((item) => `${item.evaluation_type.name}: ${item.weight}%`)
      .join("\n");
    return { title: "Update grading weights", summary: `${period}\n${weights}` };
  }
  if (change.operation === "create_subject") {
    return {
      title: "Add a subject",
      summary: `Name: ${change.name}${change.code ? `\nCode: ${change.code}` : ""}`,
    };
  }
  if (change.operation === "delete_subject") {
    return { title: "Delete a subject", summary: `Subject: ${change.subject.name}` };
  }
  if (change.operation === "create_evaluation_type") {
    return {
      title: "Add an evaluation type",
      summary: `Name: ${change.name}${change.code ? `\nCode: ${change.code}` : ""}`,
    };
  }
  if (change.operation === "delete_evaluation_type") {
    return {
      title: "Delete an evaluation type",
      summary: `Evaluation type: ${change.evaluation_type.name}`,
    };
  }
  if (change.operation === "create_academic_year") {
    return {
      title: "Add an academic year",
      summary: `${change.name}\n${change.start_date} to ${change.end_date}`,
    };
  }
  return {
    title: "Add an academic period",
    summary: `${change.name} in ${change.academic_year.name}\n${change.start_date} to ${change.end_date}`,
  };
}

function errorMessage(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("error" in value)) return undefined;
  return typeof value.error === "string" ? value.error : undefined;
}

type ToolRunRequest = Parameters<FunctionTool<typeof parameters>["runAsync"]>[0];

class ConfirmationGatedSettingsTool extends FunctionTool<typeof parameters> {
  private readonly fetchImplementation: typeof fetch;
  private readonly options: ManageTeacherHubSettingsOptions;

  constructor(options: ManageTeacherHubSettingsOptions) {
    super({
      name: "manage_teacherhub_settings",
      description:
        "Update the authenticated teacher's own school settings, academic structure, grading " +
        "weights, subjects, evaluation types, or profile name. Read settings first and use exact " +
        "names and IDs returned by read_teacherhub_data. For set_grade_weights, include every " +
        "active evaluation type and weights totaling 100. Every change requires the teacher's " +
        "confirmation. This tool cannot change roles, admin access, account status, email, or passwords.",
      parameters,
      execute: async ({ change }, toolContext) => {
        const parsedChange = teacherSettingsChangeSchema.safeParse(change);
        if (!parsedChange.success) {
          throw new Error("The requested TeacherHub settings change is invalid.");
        }
        const validatedChange = parsedChange.data;
        const accessToken = options.accessToken;
        const userId = options.userId;
        const teacherHubBaseUrl = options.teacherHubBaseUrl;
        const confirmationSecret = options.confirmationSecret;
        if (!accessToken || !userId || !teacherHubBaseUrl || !confirmationSecret) {
          throw new Error("An authenticated TeacherHub request context is required.");
        }
        if (!toolContext?.functionCallId) {
          throw new Error("The TeacherHub settings change has no idempotency context.");
        }

        const endpoint = new URL("/api/ai/teacher-data", teacherHubBaseUrl);
        const isLocalHttp =
          endpoint.protocol === "http:" && ["localhost", "127.0.0.1"].includes(endpoint.hostname);
        if (endpoint.protocol !== "https:" && !isLocalHttp) {
          throw new Error("The TeacherHub settings endpoint must use HTTPS.");
        }
        const idempotencyKey = createHash("sha256")
          .update(toolContext.functionCallId)
          .digest("hex");
        const confirmation = await signTeacherAiConfirmation(
          confirmationSecret,
          userId,
          "manage_teacherhub_settings",
          idempotencyKey,
          validatedChange,
        );

        const response = await this.fetchImplementation(endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
            "x-teacherhub-ai-confirmation": confirmation,
          },
          body: JSON.stringify(validatedChange),
        });
        const result: unknown = await response.json();
        if (!response.ok) {
          throw new Error(errorMessage(result) ?? "TeacherHub could not save that change.");
        }
        return { dataChanged: true, message: `${previewChange(validatedChange).title} completed.` };
      },
    });
    this.options = options;
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  override async checkRequireConfirmation(): Promise<boolean> {
    return Boolean(
      this.options.accessToken &&
      this.options.userId &&
      this.options.teacherHubBaseUrl &&
      this.options.confirmationSecret,
    );
  }

  override async runAsync(request: ToolRunRequest): Promise<unknown> {
    const { change: rawChange } = parameters.parse(request.args);
    const parsedChange = teacherSettingsChangeSchema.safeParse(rawChange);
    if (!parsedChange.success) {
      throw new Error("The requested TeacherHub settings change is invalid.");
    }
    const change = parsedChange.data;
    if (
      !this.options.accessToken ||
      !this.options.userId ||
      !this.options.teacherHubBaseUrl ||
      !this.options.confirmationSecret
    ) {
      return super.runAsync(request);
    }

    const confirmation = request.toolContext.toolConfirmation;
    if (!confirmation) {
      const preview = previewChange(change);
      request.toolContext.requestConfirmation({
        hint: `${preview.title}\n${preview.summary}\nApply this change?`,
        payload: { change: preview },
      });
      request.toolContext.actions.skipSummarization = true;
      return { confirmation_required: true };
    }
    if (!confirmation.confirmed) {
      return { error: "The teacher declined to change TeacherHub settings." };
    }
    return super.runAsync(request);
  }
}

export function createManageTeacherHubSettingsTool(
  options: ManageTeacherHubSettingsOptions = {},
): FunctionTool<typeof parameters> {
  return new ConfirmationGatedSettingsTool(options);
}
