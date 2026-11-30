import { FunctionTool } from "@google/adk";
import { z } from "zod";

const parameters = z
  .object({
    language: z
      .enum(["en", "fr", "ht"])
      .describe("The requested TeacherHub interface language: English, French, or Haitian Creole."),
  })
  .strict();

type ToolRunRequest = Parameters<FunctionTool<typeof parameters>["runAsync"]>[0];

class ConfirmationGatedLanguageTool extends FunctionTool<typeof parameters> {
  constructor() {
    super({
      name: "set_language",
      description:
        "Change the signed-in teacher's TeacherHub interface language to English, French, " +
        "or Haitian Creole. Use only when the teacher explicitly requests a language change. " +
        "The teacher must confirm.",
      parameters,
      execute: async ({ language }) => ({
        clientAction: { type: "set_language", language },
        message: `TeacherHub language changed to ${language}.`,
      }),
    });
  }

  override async checkRequireConfirmation(): Promise<boolean> {
    return true;
  }

  override async runAsync(request: ToolRunRequest): Promise<unknown> {
    const input = parameters.parse(request.args);
    const confirmation = request.toolContext.toolConfirmation;
    if (!confirmation) {
      request.toolContext.requestConfirmation({
        hint: `Change your TeacherHub interface language to ${input.language}?`,
        payload: { language: input.language },
      });
      request.toolContext.actions.skipSummarization = true;
      return { confirmation_required: true };
    }
    if (!confirmation.confirmed) {
      return { error: "The teacher declined to change the language." };
    }
    return super.runAsync(request);
  }
}

export function createSetLanguageTool(): FunctionTool<typeof parameters> {
  return new ConfirmationGatedLanguageTool();
}
