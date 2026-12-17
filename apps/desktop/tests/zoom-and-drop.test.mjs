import assert from "node:assert/strict";
import test from "node:test";
import { clampZoom, zoomFromKey, zoomScale } from "../src/app/zoom.ts";
import { dropZone } from "../src/features/query/tabDrop.ts";

test("o zoom 0 é o tamanho normal e cada passo muda cerca de dez por cento", () => {
  assert.equal(clampZoom(0), 0);
  assert.equal(zoomScale(0), 1);
  assert.equal(clampZoom(1.4), 1);
  assert.ok(zoomScale(1) > 1 && zoomScale(-1) < 1);
  assert.equal(clampZoom(40), 10);
  assert.equal(clampZoom(-40), -8);
});

test("Ctrl++ aumenta, Ctrl+- diminui e Ctrl+0 volta ao zero", () => {
  assert.equal(zoomFromKey({ key: "+", code: "Equal", shiftKey: true }), 1);
  assert.equal(zoomFromKey({ key: "=", code: "Equal", shiftKey: false }), 1);
  assert.equal(zoomFromKey({ key: "-", code: "Minus", shiftKey: false }), -1);
  assert.equal(zoomFromKey({ key: "0", code: "Digit0", shiftKey: false }), 0);
  assert.equal(zoomFromKey({ key: "0", code: "Digit0", shiftKey: true }), null);
  assert.equal(zoomFromKey({ key: "a", code: "KeyA", shiftKey: false }), null);
});

test("arrastar a aba para a borda escolhe o lado da divisão", () => {
  const rect = { left: 0, top: 0, width: 400, height: 200 };
  assert.equal(dropZone(rect, 20, 100), "left");
  assert.equal(dropZone(rect, 380, 100), "right");
  assert.equal(dropZone(rect, 200, 10), "up");
  assert.equal(dropZone(rect, 200, 190), "down");
  assert.equal(dropZone(rect, 200, 100), "center");
});
