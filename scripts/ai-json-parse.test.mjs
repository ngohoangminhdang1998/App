import assert from "node:assert/strict";
import { extractBalancedJsonObject, parseClaudeJson, salvageJsonObject } from "../dist/ai/json-parse.js";

const obj = { concepts: ["a"], selected_concept: "b", selected_title: "Tập 1" };
assert.deepEqual(parseClaudeJson(JSON.stringify(obj)), obj);

assert.deepEqual(
  parseClaudeJson(`Here is the plan:\n\`\`\`json\n${JSON.stringify(obj)}\n\`\`\``),
  obj,
);

const withPreamble = `Sure! ${JSON.stringify({ selected_concept: "x", logline: "y" })}`;
assert.equal((parseClaudeJson(withPreamble)).selected_concept, "x");

const trailing = '{"a":1,"b":[2,3,],}';
assert.deepEqual(parseClaudeJson(trailing), { a: 1, b: [2, 3] });

const innerQuotes = '{"title":"He said \\"hi\\""}';
assert.equal(parseClaudeJson(innerQuotes).title, 'He said "hi"');

const block = extractBalancedJsonObject('noise {"k": {"nested": true}} tail');
assert.equal(block, '{"k": {"nested": true}}');

const broken = `Almost:\n{"selected_concept":"Đen khởi nghiệp", "selected_title":"Tập mới", extra bad}`;
const salvaged = salvageJsonObject(broken, ["selected_concept", "selected_title"]);
assert.equal(salvaged?.selected_concept, "Đen khởi nghiệp");

console.log("ai-json-parse tests passed");