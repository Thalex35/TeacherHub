import * as XLSX from "xlsx";

import type { TeacherAssessmentGradeRow } from "./ai/teacher-assessment-contracts.ts";

const FIRST_NAME_HEADERS = new Set(["firstname", "givenname", "prenom", "prnom"]);
const LAST_NAME_HEADERS = new Set([
  "lastname",
  "familyname",
  "surname",
  "nomdefamille",
  "nom",
  "non",
]);
const FULL_NAME_HEADERS = new Set([
  "name",
  "fullname",
  "student",
  "studentname",
  "nom",
  "nomcomplet",
  "nomprenom",
  "non",
]);
const CLASS_HEADERS = new Set(["class", "classname", "section", "classsection", "classe", "klas"]);
const SCORE_HEADERS = new Set([
  "score",
  "mark",
  "marks",
  "points",
  "markobtained",
  "note",
  "not",
  "noteobtenue",
]);

function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function cellText(value: unknown): string {
  return String(value ?? "").trim();
}

function parseScore(value: string): number {
  const normalized = value.replace(/,/g, ".");
  const fraction = normalized.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (!fraction) return Number(normalized);

  const score = Number(fraction[1]);
  const denominator = Number(fraction[2]);
  return denominator > 0 ? score : Number.NaN;
}

function findHeaderIndex(headers: unknown[], accepted: Set<string>): number {
  return headers.findIndex((header) => accepted.has(normalizeHeader(header)));
}

function parseTable(rows: unknown[][]): TeacherAssessmentGradeRow[] {
  const headerIndex = rows.findIndex((row) => row.some((cell) => cellText(cell)));
  if (headerIndex < 0) throw new Error("The document has no student grade table.");

  const headers = rows[headerIndex] ?? [];
  const firstNameIndex = findHeaderIndex(headers, FIRST_NAME_HEADERS);
  const lastNameIndex = findHeaderIndex(headers, LAST_NAME_HEADERS);
  const fullNameIndex = findHeaderIndex(headers, FULL_NAME_HEADERS);
  const explicitScoreIndex = findHeaderIndex(headers, SCORE_HEADERS);
  const gradeHeaderIndex = findHeaderIndex(headers, new Set(["grade"]));
  const classIndex =
    findHeaderIndex(headers, CLASS_HEADERS) >= 0
      ? findHeaderIndex(headers, CLASS_HEADERS)
      : explicitScoreIndex >= 0
        ? gradeHeaderIndex
        : -1;
  const scoreIndex = explicitScoreIndex >= 0 ? explicitScoreIndex : gradeHeaderIndex;
  if ((firstNameIndex < 0 || lastNameIndex < 0) && fullNameIndex < 0) {
    throw new Error(
      "The document needs a Student Name column or separate First Name and Last Name columns.",
    );
  }
  if (classIndex < 0) throw new Error("The document needs a Class column.");
  if (scoreIndex < 0) throw new Error("The document needs a Score or Grade column.");

  const parsedRows = rows.slice(headerIndex + 1).flatMap((row, index) => {
    const fullName = fullNameIndex >= 0 ? cellText(row[fullNameIndex]) : "";
    const nameParts = fullName.split(/\s+/).filter(Boolean);
    const parsedFirstName =
      firstNameIndex >= 0
        ? cellText(row[firstNameIndex])
        : nameParts.length > 1
          ? nameParts.slice(0, -1).join(" ")
          : (nameParts[0] ?? "");
    const parsedLastName =
      lastNameIndex >= 0
        ? cellText(row[lastNameIndex])
        : nameParts.length > 1
          ? (nameParts[nameParts.length - 1] ?? "")
          : "";
    const firstName = parsedFirstName || parsedLastName;
    const lastName = parsedFirstName ? parsedLastName : "";
    const className = cellText(row[classIndex]);
    const rawScore = cellText(row[scoreIndex]);
    if (!firstName && !lastName && !className && !rawScore) return [];

    const score = parseScore(rawScore);
    const rowNumber = headerIndex + index + 2;
    if (
      (!firstName && !lastName) ||
      !className ||
      !rawScore ||
      !Number.isFinite(score) ||
      score < 0 ||
      score > 1_000 ||
      Number(score.toFixed(2)) !== score ||
      firstName.length > 120 ||
      lastName.length > 120 ||
      className.length > 120
    ) {
      throw new Error(
        `Row ${rowNumber} needs a student name, class, and non-negative numeric score.`,
      );
    }
    return [{ first_name: firstName, last_name: lastName, class_name: className, score }];
  });

  if (parsedRows.length === 0) throw new Error("The document has no student grade rows.");
  if (parsedRows.length > 100)
    throw new Error("Upload a document with no more than 100 student rows.");
  return parsedRows;
}

async function parseExcel(file: File): Promise<TeacherAssessmentGradeRow[]> {
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: false });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) throw new Error("The spreadsheet is empty.");
  const sheet = workbook.Sheets[firstSheetName];
  if (!sheet) throw new Error("The spreadsheet could not be read.");
  return parseTable(
    XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "", raw: false }),
  );
}

async function parseWordDocument(file: File): Promise<TeacherAssessmentGradeRow[]> {
  const { default: mammoth } = await import("mammoth");
  let result: Awaited<ReturnType<typeof mammoth.convertToHtml>>;
  try {
    result = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
  } catch {
    throw new Error("The Word document could not be read. Check that it is a valid .docx file.");
  }
  const document = new DOMParser().parseFromString(result.value, "text/html");
  const table = document.querySelector("table");
  if (!table) throw new Error("The Word document must contain a student grade table.");
  const rows = [...table.rows].map((row) =>
    [...row.cells].map((cell) => cell.textContent?.trim() ?? ""),
  );
  return parseTable(rows);
}

export async function parseGradeImportFile(file: File): Promise<TeacherAssessmentGradeRow[]> {
  if (file.size > 5 * 1024 * 1024) throw new Error("Choose a document smaller than 5 MB.");
  const extension = file.name.toLowerCase().split(".").pop();
  if (extension === "xlsx" || extension === "xls") return parseExcel(file);
  if (extension === "docx") return parseWordDocument(file);
  throw new Error("Choose an Excel (.xlsx, .xls) or Word (.docx) document.");
}
