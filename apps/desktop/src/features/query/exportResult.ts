import type { QueryPage } from "@gideondb/contracts";
import { strToU8, zipSync } from "fflate";

const EXCEL_ROW_LIMIT = 1_048_575;

export const RESULT_FORMATS = [
  { kind: "csv", label: "CSV", key: "C" },
  { kind: "xlsx", label: "Excel", key: "E" },
  { kind: "json", label: "JSON", key: "J" },
  { kind: "md", label: "Markdown", key: "M" },
  { kind: "xml", label: "XML", key: "X" },
] as const;

export type ResultFormat = (typeof RESULT_FORMATS)[number]["kind"];
export type ResultData = Pick<QueryPage, "columns" | "rows">;

export function resultToCsv(page: ResultData): string {
  const lines = [page.columns.map((column) => csvCell(column.name)).join(";")];
  for (const row of page.rows) {
    lines.push(row.map((cell) => csvCell(cell ?? "")).join(";"));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function resultToJson(page: ResultData): string {
  const taken = new Set<string>();
  const names = new Set(page.columns.map(({ name }) => name));
  const keys = page.columns.map(({ name }) => {
    let key = name;
    let suffix = 2;
    if (taken.has(key)) do {
      key = `${name} (${suffix++})`;
    } while (taken.has(key) || names.has(key));
    taken.add(key);
    return key;
  });
  const objects = page.rows.map((row) => {
    return Object.fromEntries(keys.map((key, index) => [key, row[index] ?? null]));
  });
  return `${JSON.stringify(objects, null, 2)}\n`;
}

export function resultToMarkdown(page: ResultData): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const cell = (value: string) => value
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/[\\|`*_~[\]]/g, "\\$&")
    .replace(/\r\n?|\n/g, "<br>");
  return [
    line(page.columns.map(({ name }) => cell(name))),
    line(page.columns.map(() => "---")),
    ...page.rows.map((row) => line(page.columns.map((_, index) => cell(row[index] ?? "NULL")))),
  ].join("\n") + "\n";
}

export function resultToXml(page: ResultData): string {
  const columns = page.columns.map(({ name }) => `    <column>${xmlEscape(name)}</column>`).join("\n");
  const rows = page.rows.map((row) =>
    `    <row>${page.columns.map((_, index) =>
      row[index] == null ? '<cell null="true"/>' : `<cell>${xmlEscape(row[index])}</cell>`,
    ).join("")}</row>`,
  ).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<result>\n  <columns>\n${columns}\n  </columns>\n  <rows>\n${rows}\n  </rows>\n</result>\n`;
}

export function resultToXlsx(page: ResultData): { bytes: Uint8Array; omitted: number } {
  const rows = page.rows.length > EXCEL_ROW_LIMIT ? page.rows.slice(0, EXCEL_ROW_LIMIT) : page.rows;
  const omitted = page.rows.length - rows.length;
  const widths = page.columns.map((column) => column.name.length);
  const sheetRows = [
    `<row r="1">${page.columns.map((column, index) => textCell(index, 1, column.name)).join("")}</row>`,
  ];
  rows.forEach((row, rowIndex) => {
    const line = rowIndex + 2;
    const cells = page.columns
      .map((_, index) => {
        const value = row[index] ?? "";
        if (value.length > widths[index]) widths[index] = value.length;
        return dataCell(index, line, row[index] ?? null);
      })
      .filter((cell) => cell !== "")
      .join("");
    sheetRows.push(`<row r="${line}">${cells}</row>`);
  });
  const columns = widths.map((length, index) => {
    const width = Math.min(80, Math.max(10, length + 2));
    return `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`;
  }).join("");
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${columns}</cols><sheetData>${sheetRows.join("")}</sheetData></worksheet>`;
  const bytes = zipSync({
    "[Content_Types].xml": strToU8(CONTENT_TYPES),
    "_rels/.rels": strToU8(ROOT_RELS),
    "xl/workbook.xml": strToU8(WORKBOOK),
    "xl/_rels/workbook.xml.rels": strToU8(WORKBOOK_RELS),
    "xl/styles.xml": strToU8(STYLES),
    "xl/worksheets/sheet1.xml": strToU8(sheet),
  });
  return { bytes, omitted };
}

export function exportFileName(connectionName: string, extension: ResultFormat): string {
  const stem = connectionName.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  return `${stem || "resultado"}-${stamp}.${extension}`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x2000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function csvCell(value: string): string {
  if (/[;"\r\n]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

function dataCell(index: number, row: number, value: string | null): string {
  if (value === null || value === "") {
    return "";
  }
  // Inteiro de 12 dígitos ou mais vira texto. No formato Geral o Excel mostra
  // 110101001001 como 1,10101E+11 e, acima de 15 dígitos, ainda perde dígitos.
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && !/^-?\d{12,}$/.test(value)) {
    return `<c r="${columnName(index)}${row}"><v>${value}</v></c>`;
  }
  return textCell(index, row, value);
}

function textCell(index: number, row: number, value: string): string {
  return `<c r="${columnName(index)}${row}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}

function columnName(index: number): string {
  let current = index + 1;
  let name = "";
  while (current > 0) {
    const remainder = (current - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    current = Math.floor((current - 1) / 26);
  }
  return name;
}

function xmlEscape(value: string): string {
  return value
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;");
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const WORKBOOK = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Resultado" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

const WORKBOOK_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`;
