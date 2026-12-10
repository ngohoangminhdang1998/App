import assert from "node:assert/strict";
import {
  MODEL_CATALOG_META,
  PREFERRED_DEFAULT_SONNET,
  mapApiModels,
  pickDefaultSonnetId,
  isModelInCatalog,
  sortModelsForUi,
} from "../dist/ai/claude-models.js";

const apiRows = mapApiModels([
  { type: "model", id: "claude-sonnet-4-20250514", display_name: "Claude Sonnet 4", lifecycle: "active", line: "sonnet" },
  { type: "model", id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", lifecycle: "active", line: "sonnet" },
  { type: "model", id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", lifecycle: "active", line: "haiku" },
  { type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", lifecycle: "active", line: "opus" },
  { type: "model", id: "claude-fable-5-2", display_name: "Claude Fable 5.2", lifecycle: "active", line: "fable" },
  { type: "model", id: "claude-opus-4-20250514", display_name: "Claude Opus 4", lifecycle: "deprecated", line: "opus" },
  { type: "model", id: "claude-3-opus-retired", display_name: "Old Opus", lifecycle: "retired", line: "opus" },
  { type: "model", id: "claude-2.1", display_name: "Claude 2.1", lifecycle: "active", line: null },
]);

assert.equal(apiRows.length, 5);
assert.equal(apiRows[0].id, PREFERRED_DEFAULT_SONNET);
assert.equal(apiRows[0].display_name, MODEL_CATALOG_META["claude-sonnet-5-5"].display_name);
assert.equal(apiRows[0].hint, MODEL_CATALOG_META["claude-sonnet-5-5"].hint);
assert.equal(apiRows.find((m) => m.family === "fable")?.id, "claude-fable-5-2");
assert.ok(apiRows.every((m) => m.lifecycle === "active"));
assert.ok(apiRows.every((m) => m.pricing_note.length > 0));

assert.equal(pickDefaultSonnetId(apiRows), "claude-sonnet-5-5");
assert.equal(pickDefaultSonnetId(apiRows.filter((m) => m.id !== "claude-sonnet-5-5")), "claude-sonnet-4-20250514");
assert.equal(isModelInCatalog("claude-haiku-5-5", apiRows), true);
assert.equal(isModelInCatalog("claude-opus-4-20250514", apiRows), false);

const sorted = sortModelsForUi([
  apiRows.find((m) => m.id === "claude-fable-5-2"),
  apiRows.find((m) => m.id === "claude-sonnet-5-5"),
]);
assert.equal(sorted[0].id, "claude-sonnet-5-5");

console.log("claude-models tests passed");