import { z } from "zod";
import { gradeFileAttachmentSchema } from "./teacher-assessment-contracts";

const sessionIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

const themeSchema = z.enum(["light", "dark", "system"]);
const languageSchema = z.enum(["en", "fr", "ht"]);

const assistantMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
});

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

const changePreviewSchema = z
  .object({
    title: z.string().min(1).max(120),
    summary: z.string().max(40_000),
  })
  .strict();

const pendingConfirmationSchema = z
  .object({
    interruptId: z.string(),
    toolName: z.string(),
    message: z.string(),
    theme: themeSchema.optional(),
    language: languageSchema.optional(),
    event: eventPreviewSchema.optional(),
    change: changePreviewSchema.optional(),
  })
  .strict();

const clientActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("set_theme"),
      theme: themeSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("set_language"),
      language: languageSchema,
    })
    .strict(),
]);

export const assistantTurnInputSchema = z.union([
  z
    .object({
      message: z.string().trim().min(1).max(4_000),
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

export const assistantTurnResponseSchema = z
  .object({
    sessionId: sessionIdSchema.optional(),
    messages: z.array(assistantMessageSchema).optional(),
    pendingConfirmations: z.array(pendingConfirmationSchema).optional(),
    createdEvents: z
      .array(
        z
          .object({
            id: z.string(),
            title: z.string(),
            event_date: z.string(),
            start_time: z.string().nullable(),
            end_time: z.string().nullable(),
            description: z.string().nullable(),
            event_type: z.string(),
          })
          .strict(),
      )
      .optional(),
    clientActions: z.array(clientActionSchema).optional(),
    dataChanged: z.boolean().optional(),
    warning: z.string().optional(),
    error: z.string().optional(),
    code: z.string().optional(),
  })
  .strict();

export const assistantSessionListResponseSchema = z
  .object({
    sessions: z.array(
      z
        .object({
          id: sessionIdSchema,
          title: z.string(),
          updatedAt: z.string(),
        })
        .strict(),
    ),
    totalItems: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
  })
  .strict();

export const assistantConversationResponseSchema = z
  .object({
    sessionId: sessionIdSchema,
    messages: z.array(assistantMessageSchema),
    pendingConfirmations: z.array(pendingConfirmationSchema),
  })
  .strict();

export const assistantSessionDeleteResponseSchema = z.object({ deleted: z.literal(true) }).strict();

export type AssistantTurnInput = z.infer<typeof assistantTurnInputSchema>;
export type AssistantTurnResponse = z.infer<typeof assistantTurnResponseSchema>;
export type AssistantSessionSummary = z.infer<
  typeof assistantSessionListResponseSchema
>["sessions"][number];
export type AssistantConversationResponse = z.infer<typeof assistantConversationResponseSchema>;
export type AssistantActionResult =
  | { ok: true; response: AssistantTurnResponse }
  | {
      ok: false;
      error: { code: string; message: string };
      response?: AssistantTurnResponse;
    };
