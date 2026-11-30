import { FunctionTool } from "@google/adk";
import { z } from "zod";

const parameters = z
  .object({
    theme: z.enum(["light", "dark", "system"]).describe("The requested TeacherHub display theme."),
  })
  .strict();

type ToolRunRequest = Parameters<FunctionTool<typeof parameters>["runAsync"]>[0];

class ConfirmationGatedThemeTool extends FunctionTool<typeof parameters> {
  constructor() {
    super({
      name: "set_theme",
      description:
        "Change the signed-in teacher's TeacherHub display theme to light, dark, or system. " +
        "Use only when the teacher explicitly requests a theme change. The teacher must confirm.",
      parameters,
      execute: async ({ theme }) => ({
        clientAction: { type: "set_theme", theme },
        message: `TeacherHub theme changed to ${theme}.`,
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
        hint: `Change your TeacherHub theme to ${input.theme}?`,
        payload: { theme: input.theme },
      });
      request.toolContext.actions.skipSummarization = true;
      return { confirmation_required: true };
    }
    if (!confirmation.confirmed) {
      return { error: "The teacher declined to change the theme." };
    }
    return super.runAsync(request);
  }
}

export function createSetThemeTool(): FunctionTool<typeof parameters> {
  return new ConfirmationGatedThemeTool();
}
