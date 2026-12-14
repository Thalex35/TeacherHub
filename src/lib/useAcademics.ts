import { useMemo } from "react";

import { computeFinalGrade, FINAL_GRADE_SCALE, normalise, avg, round } from "./calc";
import {
  useAssessments,
  useClasses,
  useEvaluationTypes,
  useGradeWeights,
  useGrades,
  useOverrides,
  usePeriods,
  useSettings,
  useStudentBonusPoints,
  useStudents,
} from "./data";
import { BONUS_EVALUATION_TYPE_CODE } from "./types";

/** Shared academic dataset + derived averages used across modules. */
export function useAcademics() {
  const classes = useClasses();
  const students = useStudents();
  const assessments = useAssessments();
  const grades = useGrades();
  const studentBonusPoints = useStudentBonusPoints();
  const types = useEvaluationTypes();
  const weights = useGradeWeights();
  const periods = usePeriods();
  const settings = useSettings();
  const overrides = useOverrides();

  const scale = Number(settings.data?.default_max_grade ?? 10);
  const precision = settings.data?.decimal_precision ?? 2;
  const activeClassIds = new Set(classes.data?.map((klass) => klass.id) ?? []);
  const visibleStudents = (students.data ?? []).filter((student) =>
    activeClassIds.has(student.class_id),
  );
  const visibleAssessments = (assessments.data ?? []).filter((assessment) =>
    activeClassIds.has(assessment.class_id),
  );
  const visibleAssessmentIds = new Set(visibleAssessments.map((assessment) => assessment.id));
  const visibleStudentIds = new Set(visibleStudents.map((student) => student.id));
  const visibleGrades = (grades.data ?? []).filter(
    (grade) =>
      visibleStudentIds.has(grade.student_id) && visibleAssessmentIds.has(grade.assessment_id),
  );
  const visibleBonusPoints = (studentBonusPoints.data ?? []).filter((entry) =>
    visibleStudentIds.has(entry.student_id),
  );

  const loading =
    classes.isLoading ||
    students.isLoading ||
    assessments.isLoading ||
    grades.isLoading ||
    studentBonusPoints.isLoading ||
    types.isLoading;

  const derived = useMemo(() => {
    const allGrades = visibleGrades;
    const bonusTypeIds = new Set(
      (types.data ?? [])
        .filter((type) => type.code === BONUS_EVALUATION_TYPE_CODE)
        .map((type) => type.id),
    );
    const allAssessments = visibleAssessments.filter(
      (assessment) => !bonusTypeIds.has(assessment.evaluation_type_id),
    );
    const assessmentById = new Map(allAssessments.map((a) => [a.id, a]));

    const studentAverage = (studentId: string, periodId?: string | null) => {
      const scores = allGrades
        .filter((g) => g.student_id === studentId && g.score !== null)
        .map((g) => ({ g, a: assessmentById.get(g.assessment_id) }))
        .filter((x) => x.a && (!periodId || x.a.period_id === periodId))
        .map((x) => normalise(Number(x.g.score), Number(x.a!.max_grade), scale));
      const a = avg(scores);
      return a === null ? null : round(a, precision);
    };

    const classAverage = (classId: string, periodId?: string | null) => {
      const ids = new Set(visibleStudents.filter((s) => s.class_id === classId).map((s) => s.id));
      const values = [...ids].map((id) => studentAverage(id, periodId)).filter((v) => v !== null);
      const a = avg(values as number[]);
      return a === null ? null : round(a, precision);
    };

    const assessmentAverage = (assessmentId: string) => {
      const a = assessmentById.get(assessmentId);
      if (!a) return null;
      const scores = allGrades
        .filter((g) => g.assessment_id === assessmentId && g.score !== null)
        .map((g) => normalise(Number(g.score), Number(a.max_grade), scale));
      const v = avg(scores);
      return v === null ? null : round(v, precision);
    };

    const finalGrade = (studentId: string, periodId: string) => {
      const periodAssessments = allAssessments.filter((a) => a.period_id === periodId);
      const ids = new Set(periodAssessments.map((a) => a.id));
      const effectiveWeights = new Map(
        (weights.data ?? [])
          .filter((weight) => weight.period_id === null)
          .map((weight) => [weight.evaluation_type_id, weight]),
      );
      for (const weight of weights.data ?? []) {
        if (weight.period_id === periodId) {
          effectiveWeights.set(weight.evaluation_type_id, weight);
        }
      }
      const result = computeFinalGrade({
        grades: allGrades.filter((g) => g.student_id === studentId && ids.has(g.assessment_id)),
        assessments: periodAssessments,
        types: (types.data ?? []).filter((type) => type.code !== BONUS_EVALUATION_TYPE_CODE),
        weights: [...effectiveWeights.values()],
        scale: FINAL_GRADE_SCALE,
        precision,
      });
      const override = (overrides.data ?? []).find(
        (o) => o.student_id === studentId && o.period_id === periodId,
      );
      const bonusPoints = Number(
        visibleBonusPoints.find(
          (entry) => entry.student_id === studentId && entry.period_id === periodId,
        )?.points ?? 0,
      );
      const isComplete = result.final !== null;
      const baseValue = isComplete ? (override ? Number(override.value) : result.final) : null;
      return {
        ...result,
        bonusPoints,
        overridden: isComplete && Boolean(override),
        value:
          baseValue === null
            ? null
            : round(Math.min(FINAL_GRADE_SCALE, baseValue + bonusPoints), precision),
      };
    };

    return { studentAverage, classAverage, assessmentAverage, finalGrade };
  }, [
    visibleGrades,
    visibleAssessments,
    visibleStudents,
    types.data,
    weights.data,
    overrides.data,
    visibleBonusPoints,
    scale,
    precision,
  ]);

  return {
    loading,
    scale,
    precision,
    classes: classes.data ?? [],
    students: visibleStudents,
    assessments: visibleAssessments,
    grades: visibleGrades,
    bonusPoints: visibleBonusPoints,
    types: types.data ?? [],
    weights: weights.data ?? [],
    periods: periods.data ?? [],
    overrides: overrides.data ?? [],
    settings: settings.data ?? null,
    ...derived,
  };
}
