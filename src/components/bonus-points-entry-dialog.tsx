import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useUpsert } from "@/lib/data";
import type { Student, StudentBonusPoints } from "@/lib/types";

const BONUS_POINTS_LIMIT = 5;

export function BonusPointsEntryDialog({
  periodId,
  periodName,
  pointsLabel,
  students,
  bonusPoints,
  open,
  onOpenChange,
}: {
  periodId: string | null;
  periodName: string;
  pointsLabel: string;
  students: Student[];
  bonusPoints: StudentBonusPoints[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const upsert = useUpsert("student_bonus_points", "student_id,period_id");
  const [values, setValues] = useState<Record<string, string>>({});

  const existing = useMemo(() => {
    const map: Record<string, string> = {};
    for (const entry of bonusPoints) {
      if (entry.period_id === periodId) map[entry.student_id] = String(entry.points);
    }
    return map;
  }, [bonusPoints, periodId]);

  useEffect(() => {
    if (open) setValues(existing);
  }, [open, existing]);

  if (!periodId) return null;

  const save = async () => {
    const rows: Record<string, unknown>[] = [];
    for (const student of students) {
      const raw = values[student.id] ?? "";
      if (raw.trim() === "") {
        if (existing[student.id] !== undefined && Number(existing[student.id]) !== 0) {
          rows.push({ student_id: student.id, period_id: periodId, points: 0 });
        }
        continue;
      }

      const points = Number(raw);
      if (
        !Number.isFinite(points) ||
        points < 0 ||
        points > BONUS_POINTS_LIMIT ||
        !/^\d+(\.\d{1,2})?$/.test(raw.trim())
      ) {
        toast.error(
          `Enter between 0 and ${BONUS_POINTS_LIMIT} points for ${student.first_name} ${student.last_name}.`,
        );
        return;
      }
      rows.push({ student_id: student.id, period_id: periodId, points });
    }

    if (!rows.length) {
      toast.error(`Enter at least one ${pointsLabel.toLowerCase()} point amount.`);
      return;
    }

    await upsert.mutateAsync(rows);
    toast.success(`${pointsLabel} points saved.`);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {pointsLabel} points — {periodName}
          </DialogTitle>
          <DialogDescription>
            Add up to 5 {pointsLabel.toLowerCase()} points per student for this period. They are
            added after the weighted grade and do not change assignment or exam scores. Final grades
            stay capped at 100.
          </DialogDescription>
        </DialogHeader>
        {students.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            This class has no students yet.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Student</TableHead>
                <TableHead className="w-32 text-right">{pointsLabel} / 5</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {students.map((student) => (
                <TableRow key={student.id}>
                  <TableCell>
                    {student.first_name} {student.last_name}
                    {student.status !== "active" ? (
                      <span className="ml-2 text-xs text-muted-foreground">(inactive)</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    <Input
                      inputMode="decimal"
                      step="0.01"
                      min={0}
                      max={BONUS_POINTS_LIMIT}
                      aria-label={`Bonus points for ${student.first_name} ${student.last_name}`}
                      className="numeric ml-auto h-9 w-24 text-right"
                      value={values[student.id] ?? ""}
                      onChange={(event) =>
                        setValues((current) => ({ ...current, [student.id]: event.target.value }))
                      }
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={upsert.isPending}>
            Save {pointsLabel.toLowerCase()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
