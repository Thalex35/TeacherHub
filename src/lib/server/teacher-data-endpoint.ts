import type { AuthenticatedCalendarRequest } from "./calendar-event-endpoint.ts";
import { CalendarEventEndpointError } from "./calendar-event-endpoint.ts";

const DATA_LIMIT = 100;
const DETAIL_LIMIT = 200;

const dataResources = [
  "overview",
  "classes",
  "students",
  "curriculum",
  "assessments",
  "grades",
  "attendance",
  "calendar",
  "settings",
  "profile",
] as const;

type DataResource = (typeof dataResources)[number];
type UserClient = AuthenticatedCalendarRequest["supabase"];

class TeacherDataEndpointError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "TeacherDataEndpointError";
  }
}

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: message, code }, { status });
}

function isDataResource(value: string | null): value is DataResource {
  return value !== null && (dataResources as readonly string[]).includes(value);
}

async function loadClasses(supabase: UserClient, className?: string, section?: string) {
  const { data, error } = await supabase
    .from("classes")
    .select("id,name,section,is_active,subject_id")
    .order("name")
    .limit(DATA_LIMIT);
  if (error) throw new Error("Classes could not be loaded.");

  const classes = data ?? [];
  if (!className) return classes;

  const matches = classes.filter(
    (item) =>
      item.name.trim().toLocaleLowerCase() === className.toLocaleLowerCase() &&
      (section === undefined ||
        item.section?.trim().toLocaleLowerCase() === section.toLocaleLowerCase()),
  );
  if (matches.length === 0) {
    throw new TeacherDataEndpointError(404, "class_not_found", "No class matches that name.");
  }
  if (matches.length > 1) {
    throw new TeacherDataEndpointError(
      409,
      "class_ambiguous",
      "More than one class matches; include its section.",
    );
  }
  return matches;
}

async function loadOverview(supabase: UserClient) {
  const [
    classes,
    activeClasses,
    students,
    activeStudents,
    units,
    lessons,
    assessments,
    grades,
    attendance,
    calendarEvents,
  ] = await Promise.all([
    supabase.from("classes").select("id", { count: "exact", head: true }),
    supabase.from("classes").select("id", { count: "exact", head: true }).eq("is_active", true),
    supabase.from("students").select("id", { count: "exact", head: true }),
    supabase.from("students").select("id", { count: "exact", head: true }).eq("status", "active"),
    supabase.from("units").select("id", { count: "exact", head: true }),
    supabase.from("lessons").select("id", { count: "exact", head: true }),
    supabase.from("assessments").select("id", { count: "exact", head: true }),
    supabase.from("grades").select("id", { count: "exact", head: true }),
    supabase.from("attendance").select("id", { count: "exact", head: true }),
    supabase.from("calendar_events").select("id", { count: "exact", head: true }),
  ]);
  if (
    [
      classes,
      activeClasses,
      students,
      activeStudents,
      units,
      lessons,
      assessments,
      grades,
      attendance,
      calendarEvents,
    ].some((result) => result.error)
  ) {
    throw new Error("The TeacherHub overview could not be loaded.");
  }
  return {
    classes: classes.count ?? 0,
    active_classes: activeClasses.count ?? 0,
    students: students.count ?? 0,
    active_students: activeStudents.count ?? 0,
    units: units.count ?? 0,
    lessons: lessons.count ?? 0,
    assessments: assessments.count ?? 0,
    grades: grades.count ?? 0,
    attendance_records: attendance.count ?? 0,
    calendar_events: calendarEvents.count ?? 0,
  };
}

async function loadStudents(supabase: UserClient, classId?: string) {
  let query = supabase
    .from("students")
    .select("id,first_name,last_name,student_code,status,class_id")
    .order("last_name")
    .order("first_name")
    .limit(DETAIL_LIMIT);
  if (classId) query = query.eq("class_id", classId);
  const { data, error } = await query;
  if (error) throw new Error("Student records could not be loaded.");
  return data ?? [];
}

async function getTeacherData(
  supabase: UserClient,
  resource: DataResource,
  userId: string,
  className?: string,
  section?: string,
  unitPosition?: number,
): Promise<unknown> {
  if (resource === "overview") return loadOverview(supabase);
  if (resource === "settings") {
    const [settings, years, periods, subjects, evaluationTypes, gradeWeights] = await Promise.all([
      supabase
        .from("app_settings")
        .select(
          "school_name,school_info,teacher_name,current_year_id,current_period_id,default_max_grade,decimal_precision,allow_grade_override",
        )
        .maybeSingle(),
      supabase
        .from("academic_years")
        .select("id,name,start_date,end_date,is_active,is_current")
        .order("start_date", { ascending: false })
        .limit(DATA_LIMIT),
      supabase
        .from("academic_periods")
        .select("id,academic_year_id,name,start_date,end_date,sort_order,is_current,status")
        .order("sort_order")
        .limit(DATA_LIMIT),
      supabase
        .from("subjects")
        .select("id,name,code,color,is_active")
        .order("name")
        .limit(DATA_LIMIT),
      supabase
        .from("evaluation_types")
        .select("id,name,code,is_active,is_system")
        .order("name")
        .limit(DATA_LIMIT),
      supabase
        .from("grade_weights")
        .select("id,period_id,evaluation_type_id,weight")
        .order("period_id")
        .limit(DETAIL_LIMIT),
    ]);
    if (
      settings.error ||
      years.error ||
      periods.error ||
      subjects.error ||
      evaluationTypes.error ||
      gradeWeights.error
    ) {
      throw new Error("TeacherHub settings could not be loaded.");
    }
    return {
      settings: settings.data,
      academic_years: years.data ?? [],
      academic_periods: periods.data ?? [],
      subjects: subjects.data ?? [],
      evaluation_types: evaluationTypes.data ?? [],
      grade_weights: gradeWeights.data ?? [],
      truncated:
        (years.data ?? []).length === DATA_LIMIT ||
        (periods.data ?? []).length === DATA_LIMIT ||
        (subjects.data ?? []).length === DATA_LIMIT ||
        (evaluationTypes.data ?? []).length === DATA_LIMIT ||
        (gradeWeights.data ?? []).length === DETAIL_LIMIT,
    };
  }
  if (resource === "profile") {
    const { data, error } = await supabase
      .from("profiles" as never)
      .select("id,full_name,email,role,account_status")
      .eq("id", userId)
      .maybeSingle();
    if (error) throw new Error("Your TeacherHub profile could not be loaded.");
    return { profile: data };
  }

  if (section && !className) {
    throw new TeacherDataEndpointError(
      400,
      "class_required",
      "A class name is required with a section.",
    );
  }
  const classes = await loadClasses(supabase, className, section);
  const classIds = classes.map((item) => item.id);
  const classNameById = new Map(
    classes.map((item) => [item.id, item.name + (item.section ? ` ${item.section}` : "")]),
  );
  const classId = classIds.length === 1 ? classIds[0] : undefined;

  if (resource === "classes") return { classes };

  if (resource === "students") {
    const students = await loadStudents(supabase, classId);
    return {
      classes,
      students: students.map((student) => ({
        ...student,
        class_name: classNameById.get(student.class_id) ?? "Unknown class",
      })),
      truncated: students.length === DETAIL_LIMIT,
    };
  }

  if (resource === "curriculum") {
    let unitsQuery = supabase
      .from("units")
      .select("id,class_id,title,description,position,is_active")
      .order("position")
      .limit(DETAIL_LIMIT);
    if (classId) {
      unitsQuery = unitsQuery.eq("class_id", classId);
    }
    if (unitPosition !== undefined) unitsQuery = unitsQuery.eq("position", unitPosition);

    const unitsResult = await unitsQuery;
    if (unitsResult.error) throw new Error("Curriculum units could not be loaded.");
    const units = unitsResult.data ?? [];
    const unitIds = units.map((unit) => unit.id);
    let lessonsQuery = supabase
      .from("lessons")
      .select(
        "id,class_id,unit_id,topic_id,title,description,objectives,theory,practical,assignment_section,estimated_minutes,planned_date,status,position",
      )
      .order("position")
      .limit(DETAIL_LIMIT);
    let lessonsResult;
    if (unitPosition !== undefined && unitIds.length) {
      lessonsResult = await lessonsQuery.in("unit_id", unitIds);
    } else if (unitPosition !== undefined) {
      lessonsResult = { data: [], error: null };
    } else if (classId) {
      lessonsQuery = lessonsQuery.eq("class_id", classId);
      lessonsResult = await lessonsQuery;
    } else {
      lessonsResult = await lessonsQuery;
    }
    if (lessonsResult.error) throw new Error("Lesson plans could not be loaded.");

    const topicsResult = unitIds.length
      ? await supabase
          .from("topics")
          .select("id,unit_id,title,description,position,is_active")
          .in("unit_id", unitIds)
          .order("position")
          .limit(DETAIL_LIMIT)
      : { data: [], error: null };
    if (topicsResult.error) throw new Error("Curriculum topics could not be loaded.");

    return {
      classes,
      units: units.map((unit) => ({
        ...unit,
        class_name: classNameById.get(unit.class_id) ?? "Unknown class",
      })),
      topics: topicsResult.data ?? [],
      lessons: (lessonsResult.data ?? []).map((lesson) => ({
        ...lesson,
        class_name: classNameById.get(lesson.class_id) ?? "Unknown class",
      })),
      truncated:
        units.length === DETAIL_LIMIT ||
        (lessonsResult.data ?? []).length === DETAIL_LIMIT ||
        (topicsResult.data ?? []).length === DETAIL_LIMIT,
    };
  }

  if (resource === "assessments" || resource === "grades") {
    if (resource === "grades" && !classId) {
      throw new TeacherDataEndpointError(
        400,
        "class_required",
        "Choose a class to load its grade records.",
      );
    }

    let assessmentsQuery = supabase
      .from("assessments")
      .select(
        "id,class_id,period_id,evaluation_type_id,unit_id,topic_id,lesson_id,title,description,instructions,date,max_grade,weight,status",
      )
      .order("date", { ascending: false })
      .limit(DETAIL_LIMIT);
    if (classId) assessmentsQuery = assessmentsQuery.eq("class_id", classId);
    const [assessmentsResult, typesResult, periodsResult] = await Promise.all([
      assessmentsQuery,
      supabase.from("evaluation_types").select("id,name,code,is_active").limit(DATA_LIMIT),
      supabase
        .from("academic_periods")
        .select("id,name,start_date,end_date,is_current,status")
        .limit(DATA_LIMIT),
    ]);
    if (assessmentsResult.error || typesResult.error || periodsResult.error) {
      throw new Error("Assessment data could not be loaded.");
    }

    const assessments = assessmentsResult.data ?? [];
    const payload = {
      classes,
      assessments: assessments.map((assessment) => ({
        ...assessment,
        class_name: classNameById.get(assessment.class_id) ?? "Unknown class",
      })),
      evaluation_types: typesResult.data ?? [],
      academic_periods: periodsResult.data ?? [],
      truncated: assessments.length === DETAIL_LIMIT,
    };
    if (resource === "assessments") return payload;

    const students = await loadStudents(supabase, classId);
    const assessmentIds = assessments.map((assessment) => assessment.id);
    const gradesResult = assessmentIds.length
      ? await supabase
          .from("grades")
          .select("id,assessment_id,student_id,score,comment")
          .in("assessment_id", assessmentIds)
          .limit(DETAIL_LIMIT)
      : { data: [], error: null };
    if (gradesResult.error) throw new Error("Grade records could not be loaded.");
    const studentNameById = new Map(
      students.map((student) => [student.id, `${student.first_name} ${student.last_name}`]),
    );
    return {
      ...payload,
      students,
      grades: (gradesResult.data ?? []).map((grade) => ({
        ...grade,
        student_name: studentNameById.get(grade.student_id) ?? "Unknown student",
      })),
      truncated: payload.truncated || (gradesResult.data ?? []).length === DETAIL_LIMIT,
    };
  }

  if (resource === "attendance") {
    if (!classId) {
      throw new TeacherDataEndpointError(
        400,
        "class_required",
        "Choose a class to load its attendance records.",
      );
    }
    const [students, attendanceResult] = await Promise.all([
      loadStudents(supabase, classId),
      supabase
        .from("attendance")
        .select("id,class_id,student_id,session_date,status,note")
        .eq("class_id", classId)
        .order("session_date", { ascending: false })
        .limit(DETAIL_LIMIT),
    ]);
    if (attendanceResult.error) throw new Error("Attendance records could not be loaded.");
    const studentNameById = new Map(
      students.map((student) => [student.id, `${student.first_name} ${student.last_name}`]),
    );
    return {
      classes,
      attendance: (attendanceResult.data ?? []).map((record) => ({
        ...record,
        student_name: studentNameById.get(record.student_id) ?? "Unknown student",
      })),
      truncated: (attendanceResult.data ?? []).length === DETAIL_LIMIT,
    };
  }

  if (resource === "calendar") {
    let eventsQuery = supabase
      .from("calendar_events")
      .select("id,title,description,event_date,start_time,end_time,event_type,class_id,subject_id")
      .order("event_date", { ascending: false })
      .limit(DETAIL_LIMIT);
    if (classId) eventsQuery = eventsQuery.eq("class_id", classId);
    const { data, error } = await eventsQuery;
    if (error) throw new Error("Calendar events could not be loaded.");
    return {
      classes,
      events: (data ?? []).map((event) => ({
        ...event,
        class_name: event.class_id ? (classNameById.get(event.class_id) ?? "Unknown class") : null,
      })),
      truncated: (data ?? []).length === DETAIL_LIMIT,
    };
  }

  throw new TeacherDataEndpointError(
    400,
    "invalid_resource",
    "Choose a supported TeacherHub data resource.",
  );
}

export type TeacherDataEndpointDependencies = {
  authenticate: (request: Request) => Promise<AuthenticatedCalendarRequest>;
};

export function createTeacherDataGetHandler(
  dependencies: TeacherDataEndpointDependencies,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== "GET") {
      return jsonError(405, "method_not_allowed", "Use GET to read TeacherHub data.");
    }

    try {
      const context = await dependencies.authenticate(request);
      const parameters = new URL(request.url).searchParams;
      const resource = parameters.get("resource");
      if (!isDataResource(resource)) {
        return jsonError(400, "invalid_resource", "Choose a supported TeacherHub data resource.");
      }

      const className = parameters.get("className")?.trim();
      if (className && (className.length > 120 || /[\r\n]/.test(className))) {
        return jsonError(400, "invalid_class", "The class name is invalid.");
      }
      const section = parameters.get("section")?.trim();
      if (section && (section.length > 64 || /[\r\n]/.test(section))) {
        return jsonError(400, "invalid_section", "The class section is invalid.");
      }
      const unitPositionValue = parameters.get("unitPosition");
      let unitPosition: number | undefined;
      if (unitPositionValue !== null) {
        if (!/^[1-9]\d{0,3}$/.test(unitPositionValue)) {
          return jsonError(
            400,
            "invalid_unit_position",
            "The curriculum unit position must be a positive whole number.",
          );
        }
        if (resource !== "curriculum") {
          return jsonError(
            400,
            "invalid_unit_position",
            "A unit position can only be used when reading curriculum.",
          );
        }
        if (!className) {
          return jsonError(
            400,
            "class_required",
            "A class name is required when requesting a specific curriculum unit.",
          );
        }
        unitPosition = Number(unitPositionValue);
      }
      const data = await getTeacherData(
        context.supabase,
        resource,
        context.userId,
        className || undefined,
        section || undefined,
        unitPosition,
      );
      return Response.json({ resource, data });
    } catch (error) {
      if (error instanceof CalendarEventEndpointError) {
        return jsonError(error.status, error.code, error.message);
      }
      if (error instanceof TeacherDataEndpointError) {
        return jsonError(error.status, error.code, error.message);
      }

      console.error(
        `[teacher-data] request failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
      return jsonError(503, "teacher_data_unavailable", "TeacherHub data could not be loaded.");
    }
  };
}
