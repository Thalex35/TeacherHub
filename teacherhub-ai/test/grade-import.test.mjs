import assert from "node:assert/strict";
import test from "node:test";

import * as XLSX from "xlsx";
import { parseGradeImportFile } from "../../src/lib/grade-import.ts";

function createSpreadsheet(rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "Results");
  return new File([XLSX.write(workbook, { type: "buffer", bookType: "xlsx" })], "grades.xlsx");
}

test("imports French full-name/class headers and uses the numerator of fraction scores", async () => {
  const rows = await parseGradeImportFile(
    createSpreadsheet([
      ["Timestamp", "Score", "Nom complet", "Classe", "Question 1"],
      ["2026-12-14", "13 / 24", "Ada Lovelace", "7 eme", "Vrai"],
      ["2026-12-15", "12/20", "Grace Hopper", "7 eme", "Faux"],
      ["2026-12-16", "14 / 24", "Thalon", "7 eme", "Vrai"],
    ]),
  );

  assert.deepEqual(rows, [
    { first_name: "Ada", last_name: "Lovelace", class_name: "7 eme", score: 13 },
    { first_name: "Grace", last_name: "Hopper", class_name: "7 eme", score: 12 },
    { first_name: "Thalon", last_name: "", class_name: "7 eme", score: 14 },
  ]);
});
