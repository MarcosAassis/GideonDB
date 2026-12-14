import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { exportFileName, resultToCsv, resultToJson, resultToMarkdown, resultToXlsx, resultToXml } from "../src/features/query/exportResult.ts";

const page = {
  columns: ["A | B", "repetido", "repetido", "repetido (2)", "__proto__"].map((name) => ({ name, dataType: "text" })),
  rows: [["<Olá> & 😀\r\nsegunda | linha", null, "", "001", "texto"]],
};

test("exporta Markdown escapando colunas, separadores, quebras e HTML dos dados", () => {
  const [header, divider, row] = resultToMarkdown(page).split("\n");
  assert.ok(header.startsWith("| A \\| B |"));
  assert.equal(divider, "| --- | --- | --- | --- | --- |");
  assert.ok(row.startsWith("| &lt;Olá&gt; &amp; 😀<br>segunda \\| linha | NULL |  |"));
  assert.match(exportFileName("Banco de teste", "md"), /^Banco-de-teste-.+\.md$/);
});

test("XML preserva ordem, cabeçalhos repetidos, texto Unicode e a diferença entre NULL e vazio", () => {
  const xml = resultToXml(page);
  assert.equal(xml.match(/<column>repetido<\/column>/g).length, 2);
  assert.ok(xml.includes('<cell>&lt;Olá&gt; &amp; 😀&#13;\nsegunda | linha</cell><cell null="true"/><cell></cell><cell>001</cell>'));
  assert.doesNotMatch(resultToXml({ ...page, rows: [["\0\uFFFFlido"]] }), /\0|\uFFFF/);
  assert.match(exportFileName("Banco", "xml"), /^Banco-.+\.xml$/);
});

test("JSON não perde valores com nomes repetidos, inclusive quando um sufixo já existe", () => {
  const [row] = JSON.parse(resultToJson(page));
  assert.deepEqual(Object.keys(row), ["A | B", "repetido", "repetido (3)", "repetido (2)", "__proto__"]);
  assert.equal(row.repetido, null);
  assert.equal(row["repetido (3)"], "");
  assert.equal(row["repetido (2)"], "001");
  assert.equal(row.__proto__, "texto");
});

test("CSV e Excel continuam exportando cabeçalhos e células", () => {
  assert.ok(resultToCsv(page).startsWith("\uFEFFA | B;repetido;repetido;repetido (2);__proto__\r\n"));
  const { bytes, omitted } = resultToXlsx(page);
  const sheet = strFromU8(unzipSync(bytes)["xl/worksheets/sheet1.xml"]);
  assert.equal(omitted, 0);
  assert.ok(sheet.includes('<c r="D2" t="inlineStr"><is><t xml:space="preserve">001</t>'));
});

test("Excel grava código numérico longo como texto e mantém valores curtos como número", () => {
  const { bytes } = resultToXlsx({
    columns: ["conta", "debito"].map((name) => ({ name, dataType: "text" })),
    rows: [["110101001001", "227836"], ["110102001001", "240000000"]],
  });
  const sheet = strFromU8(unzipSync(bytes)["xl/worksheets/sheet1.xml"]);
  assert.ok(sheet.includes('<c r="A2" t="inlineStr"><is><t xml:space="preserve">110101001001</t>'));
  assert.ok(sheet.includes('<c r="A3" t="inlineStr"><is><t xml:space="preserve">110102001001</t>'));
  assert.ok(sheet.includes('<c r="B2"><v>227836</v></c>'));
  assert.ok(sheet.includes('<c r="B3"><v>240000000</v></c>'));
  assert.match(sheet, /<col min="1" max="1" width="14"/);
});
