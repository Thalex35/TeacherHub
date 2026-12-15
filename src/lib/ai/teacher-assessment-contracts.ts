import { z } from "zod";

const namedRowSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(120),
  })
  .strict();

const classSchema = namedRowSchema
  .extend({ section: z.string().max(64).nullable().optional() })
  .strict();

const gradeRowSchema = z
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
  .strict();

export const gradeFileAttachmentSchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    rows: z.array(gradeRowSchema).min(1).max(100),
  })
  .strict();
export type GradeFileAttachment = z.infer<typeof gradeFileAttachmentSchema>;

export const teacherAssessmentActionSchema = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("create_evaluation"),
      class: classSchema,
      evaluation_type: namedRowSchema,
      period: namedRowSchema.nullable().optional(),
      unit: namedRowSchema.nullable().optional(),
      title: z.string().trim().min(1).max(200),
      description: z.string().max(1_200).nullable().optional(),
      instructions: z.string().max(1_200).nullable().optional(),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      max_grade: z.number().finite().positive().max(1_000),
      weight: z.number().finite().positive().max(1_000).default(1),
    })
    .strict(),
  z
    .object({
      operation: z.literal("import_grades"),
      class: classSchema,
      assessment: namedRowSchema,
      rows: z.array(gradeRowSchema).min(1).max(100),
    })
    .strict(),
]);

export type TeacherAssessmentAction = z.infer<typeof teacherAssessmentActionSchema>;
export type TeacherAssessmentGradeRow = z.infer<typeof gradeRowSchema>;
