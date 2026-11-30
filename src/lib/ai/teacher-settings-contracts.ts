import { z } from "zod";

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  });

const namedRowSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(80),
  })
  .strict();

const gradeWeightSchema = z.object({
  evaluation_type: namedRowSchema,
  weight: z.number().finite().min(0).max(100),
});

const rawTeacherSettingsChangeSchema = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("update_school_settings"),
      values: z
        .object({
          school_name: z.string().trim().min(1).max(120).optional(),
          school_info: z.string().max(2_000).nullable().optional(),
          teacher_name: z.string().trim().min(1).max(120).optional(),
          default_max_grade: z.number().finite().positive().max(1_000).optional(),
          decimal_precision: z.number().int().min(0).max(3).optional(),
          allow_grade_override: z.boolean().optional(),
          current_year_name: z.string().trim().min(1).max(80).nullable().optional(),
          current_period_name: z.string().trim().min(1).max(80).nullable().optional(),
        })
        .strict()
        .refine((values) => Object.keys(values).length > 0),
    })
    .strict(),
  z
    .object({
      operation: z.literal("update_profile_name"),
      full_name: z.string().trim().min(2).max(100),
    })
    .strict(),
  z
    .object({
      operation: z.literal("set_grade_weights"),
      period: namedRowSchema.nullable(),
      weights: z
        .array(gradeWeightSchema)
        .min(1)
        .max(40)
        .refine(
          (weights) =>
            new Set(weights.map((item) => item.evaluation_type.id)).size === weights.length,
        )
        .refine(
          (weights) =>
            Math.abs(weights.reduce((total, item) => total + item.weight, 0) - 100) < 0.001,
        ),
    })
    .strict(),
  z
    .object({
      operation: z.literal("create_subject"),
      name: z.string().trim().min(1).max(80),
      code: z.string().trim().max(24).optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("delete_subject"),
      subject: namedRowSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal("create_evaluation_type"),
      name: z.string().trim().min(1).max(80),
      code: z
        .string()
        .trim()
        .min(1)
        .max(32)
        .regex(/^[a-z0-9_]+$/)
        .optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("delete_evaluation_type"),
      evaluation_type: namedRowSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal("create_academic_year"),
      name: z.string().trim().min(1).max(80),
      start_date: dateSchema,
      end_date: dateSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal("create_academic_period"),
      name: z.string().trim().min(1).max(80),
      academic_year: namedRowSchema,
      start_date: dateSchema,
      end_date: dateSchema,
    })
    .strict(),
]);

export const teacherSettingsChangeSchema = rawTeacherSettingsChangeSchema.superRefine(
  (change, context) => {
    if (
      (change.operation === "create_academic_year" ||
        change.operation === "create_academic_period") &&
      change.end_date <= change.start_date
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["end_date"],
        message: "The end date must be after the start date.",
      });
    }
  },
);

export type TeacherSettingsChange = z.infer<typeof teacherSettingsChangeSchema>;
