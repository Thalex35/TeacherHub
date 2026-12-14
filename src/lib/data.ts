import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import type {
  AcademicPeriod,
  AcademicYear,
  AppSettings,
  Assessment,
  Attendance,
  CalendarEvent,
  EvaluationType,
  FinalGradeOverride,
  Grade,
  GradeWeight,
  Klass,
  Lesson,
  QuickNote,
  Student,
  StudentBonusPoints,
  Subject,
  Teacher,
  Topic,
  TopicSlide,
  Unit,
} from "./types";

type TableName =
  | "teachers"
  | "subjects"
  | "academic_years"
  | "academic_periods"
  | "classes"
  | "students"
  | "units"
  | "topics"
  | "topic_slides"
  | "lessons"
  | "evaluation_types"
  | "assessments"
  | "grades"
  | "student_bonus_points"
  | "attendance"
  | "calendar_events"
  | "grade_weights"
  | "final_grade_overrides"
  | "app_settings"
  | "quick_notes";

async function selectAll<R>(table: TableName, order?: { column: string; ascending?: boolean }[]) {
  let q = supabase.from(table).select("*");
  for (const o of order ?? []) q = q.order(o.column, { ascending: o.ascending ?? true });
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as R[];
}

function list<R>(
  key: TableName,
  order?: { column: string; ascending?: boolean }[],
  enabled = true,
) {
  return { queryKey: [key], queryFn: () => selectAll<R>(key, order), enabled };
}

export const useTeachers = () => useQuery(list<Teacher>("teachers", [{ column: "full_name" }]));
export const useSubjects = () => useQuery(list<Subject>("subjects", [{ column: "name" }]));
export const useYears = () =>
  useQuery(list<AcademicYear>("academic_years", [{ column: "start_date", ascending: false }]));
export const usePeriods = () =>
  useQuery(list<AcademicPeriod>("academic_periods", [{ column: "sort_order" }]));
export const useClasses = (includeInactive = false) =>
  useQuery({
    ...list<Klass>("classes", [{ column: "sort_order" }, { column: "name" }]),
    queryKey: ["classes", includeInactive ? "all" : "active"],
    queryFn: async () => {
      const classes = await selectAll<Klass>("classes", [
        { column: "sort_order" },
        { column: "name" },
      ]);
      return includeInactive ? classes : classes.filter((klass) => klass.is_active);
    },
  });
export const useStudents = () =>
  useQuery(list<Student>("students", [{ column: "last_name" }, { column: "first_name" }]));
export const useUnits = () => useQuery(list<Unit>("units", [{ column: "position" }]));
export const useTopics = () => useQuery(list<Topic>("topics", [{ column: "position" }]));
export const useTopicSlides = () => useQuery(list<TopicSlide>("topic_slides"));
export const useLessons = () =>
  useQuery(list<Lesson>("lessons", [{ column: "position" }, { column: "planned_date" }]));
export const useEvaluationTypes = () =>
  useQuery(list<EvaluationType>("evaluation_types", [{ column: "created_at" }]));
export const useAssessments = () =>
  useQuery(list<Assessment>("assessments", [{ column: "date", ascending: false }]));
export const useGrades = () => useQuery(list<Grade>("grades"));
export const useStudentBonusPoints = () =>
  useQuery(list<StudentBonusPoints>("student_bonus_points"));
export const useAttendance = () =>
  useQuery(list<Attendance>("attendance", [{ column: "session_date", ascending: false }]));
export const useEvents = () =>
  useQuery(list<CalendarEvent>("calendar_events", [{ column: "event_date" }]));
export const useQuickNotes = () =>
  useQuery(list<QuickNote>("quick_notes", [{ column: "created_at", ascending: false }]));
export const useGradeWeights = () => useQuery(list<GradeWeight>("grade_weights"));
export const useOverrides = () => useQuery(list<FinalGradeOverride>("final_grade_overrides"));

export function useSettings() {
  return useQuery({
    queryKey: ["app_settings"],
    queryFn: async () => {
      const { data, error } = await supabase.from("app_settings").select("*").maybeSingle();
      if (error) throw new Error(error.message);
      return data as AppSettings | null;
    },
  });
}

/** Generic write helpers — all invalidate the matching cache key. */
export function useUpsert(table: TableName, onConflict?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (rows: Record<string, unknown> | Record<string, unknown>[]) => {
      const { error } = await supabase
        .from(table)
        .upsert(rows as never, onConflict ? { onConflict } : undefined);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [table] });
      if (table === "app_settings") void qc.invalidateQueries({ queryKey: ["app_settings"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export function useInsert(table: TableName) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (row: Record<string, unknown>) => {
      const { data, error } = await supabase
        .from(table)
        .insert(row as never)
        .select()
        .single();
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: [table] }),
    onError: (e: Error) => toast.error(e.message),
  });
}

export function useUpdate(table: TableName) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, values }: { id: string; values: Record<string, unknown> }) => {
      const { error } = await supabase
        .from(table)
        .update(values as never)
        .eq("id", id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [table] });
      if (table === "app_settings") void qc.invalidateQueries({ queryKey: ["app_settings"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export function useRemove(table: TableName) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from(table).delete().eq("id", id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: [table] }),
    onError: (e: Error) => toast.error(e.message),
  });
}

export function useUploadTopicSlide() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ topicId, file }: { topicId: string; file: File }) => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("You must be signed in to upload a slide.");

      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-");
      const path = `${user.id}/${topicId}/${crypto.randomUUID()}-${safeName}`;
      const { error: uploadError } = await supabase.storage
        .from("topic-slides")
        .upload(path, file, { contentType: file.type || "application/octet-stream" });
      if (uploadError) throw new Error(uploadError.message);

      const { data: previous } = await supabase
        .from("topic_slides")
        .select("storage_path")
        .eq("topic_id", topicId)
        .maybeSingle();
      const { data, error } = await supabase
        .from("topic_slides")
        .upsert(
          {
            topic_id: topicId,
            owner_id: user.id,
            file_name: file.name,
            file_size: file.size,
            mime_type: file.type || "application/octet-stream",
            storage_path: path,
          } as never,
          { onConflict: "topic_id" },
        )
        .select()
        .single();
      if (error) {
        await supabase.storage.from("topic-slides").remove([path]);
        throw new Error(error.message);
      }
      if (previous?.storage_path) {
        await supabase.storage.from("topic-slides").remove([previous.storage_path]);
      }
      return data as TopicSlide;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["topic_slides"] }),
    onError: (e: Error) => toast.error(e.message),
  });
}
