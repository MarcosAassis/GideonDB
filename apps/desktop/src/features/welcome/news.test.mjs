import assert from "node:assert/strict";
import test from "node:test";
import { shouldShowNews } from "./news.ts";

test("mostra as novidades até a versão atual ser dispensada", () => {
  assert.equal(shouldShowNews(null, "0.1.4"), true);
  assert.equal(shouldShowNews(undefined, "0.1.4"), true);
  assert.equal(shouldShowNews("0.1.3", "0.1.4"), true);
  assert.equal(shouldShowNews("0.1.4", "0.1.4"), false);
  assert.equal(shouldShowNews("0.1.4", "1.0.1"), true);
  assert.equal(shouldShowNews("1.0.1", "1.0.1"), false);
  assert.equal(shouldShowNews("1.0.1", "1.0.2"), true);
  assert.equal(shouldShowNews("1.0.2", "1.0.2"), false);
  assert.equal(shouldShowNews("1.0.2", "1.0.3"), true);
  assert.equal(shouldShowNews("1.0.3", "1.0.3"), false);
  assert.equal(shouldShowNews("1.0.3", "1.0.4"), true);
  assert.equal(shouldShowNews("1.0.4", "1.0.4"), false);
  assert.equal(shouldShowNews("1.0.4", "1.0.5"), true);
  assert.equal(shouldShowNews("1.0.5", "1.0.5"), false);
  assert.equal(shouldShowNews("1.0.5", "1.0.6"), true);
  assert.equal(shouldShowNews("1.0.6", "1.0.6"), false);
  assert.equal(shouldShowNews("1.0.6", "1.0.7"), true);
  assert.equal(shouldShowNews("1.0.7", "1.0.7"), false);
  assert.equal(shouldShowNews("1.0.7", "1.0.8"), true);
  assert.equal(shouldShowNews("1.0.8", "1.0.8"), false);
  assert.equal(shouldShowNews(null, undefined), false);
  assert.equal(shouldShowNews(null, ""), false);
});
