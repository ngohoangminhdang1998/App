import assert from "node:assert/strict";
import { flowComposerSegments, isPlaceholderMention, parsePromptMentions } from "../dist/flow-mentions.js";

const names = (segments) => segments.filter((s) => s.type === "character").map((s) => s.name);

const one = parsePromptMentions('@DEN Từ giờ tao sẽ trưởng thành nha.');
assert.deepEqual(names(one), ["DEN"]);
assert.equal(one[0].type, "character");
assert.equal(one[1].value, " Từ giờ tao sẽ trưởng thành nha.");

const two = parsePromptMentions("@DEN nói chuyện với @KHOADAUBO.");
assert.deepEqual(names(two), ["DEN", "KHOADAUBO"]);
assert.equal(two[1].value, " nói chuyện với ");
assert.equal(two[3].value, ".");

const lines = parsePromptMentions('@DEN nói: "Từ giờ tao sẽ trưởng thành."\n@KHOADAUBO trả lời: "Mày chỉ được cái mỏm."');
assert.deepEqual(names(lines), ["DEN", "KHOADAUBO"]);
assert.ok(lines[1].value.includes("trưởng thành."));
assert.ok(lines[3].value.startsWith(" trả lời:"));

const three = parsePromptMentions("@DEN, @KHOADAUBO và @BAOANHMAMRUOC cùng xuất hiện.");
assert.deepEqual(names(three), ["DEN", "KHOADAUBO", "BAOANHMAMRUOC"]);
assert.equal(three[1].value, ", ");
assert.equal(three[3].value, " và ");

const plain = parsePromptMentions("Một căn nhà Việt Nam vào buổi sáng.");
assert.deepEqual(plain, [{ type: "text", value: "Một căn nhà Việt Nam vào buổi sáng." }]);

const email = parsePromptMentions("Gửi a@gmail.com rồi gọi @TIN.");
assert.deepEqual(names(email), ["TIN"]);
assert.ok(email[0].value.includes("a@gmail.com"));

const near = parsePromptMentions("@DEN đứng cạnh @DEN_2.");
assert.deepEqual(names(near), ["DEN", "DEN_2"]);

const scene = `SCENE:
@DEN and @KHOADAUBO are standing together.
@DEN suddenly becomes serious while talking to @KHOADAUBO.

CHARACTER:
Use the attached @DEN character reference.
Use the attached @KHOADAUBO character reference.

DIALOGUE:
SPOKEN TIMELINE:
0.0-2.1s: @DEN says:
"Từ giờ tao sẽ không sân si sự đời nữa."

2.1-5.8s: @KHOADAUBO immediately replies:
"Mày chỉ được cái mỏm."

PERFORMANCE:
@DEN speaks with excessive confidence.
@KHOADAUBO looks skeptical.
`;
const planned = parsePromptMentions(scene);
assert.deepEqual(names(planned), ["DEN", "KHOADAUBO"]);
const spoken = planned.filter((s) => s.type === "text").map((s) => s.value).join("");
assert.ok(spoken.includes("@DEN and @KHOADAUBO are standing"));
assert.ok(spoken.includes('0.0-2.1s: @DEN says:'));
assert.ok(spoken.includes('2.1-5.8s: @KHOADAUBO immediately replies:'));

const composer = flowComposerSegments(scene);
assert.deepEqual(names(composer), ["DEN", "KHOADAUBO"]);
const flat = composer.map((s) => (s.type === "character" ? `@${s.name}` : s.value)).join("");
assert.ok(flat.includes("|| 2.1-5.8s: @KHOADAUBO immediately replies:"));
assert.ok(flat.includes("SPEAKING TURNS: one voice at a time"));
assert.ok(!flat.includes("\n"));
assert.equal(names(composer).filter((n) => n === "DEN").length, 1);
assert.equal(names(composer).filter((n) => n === "KHOADAUBO").length, 1);

assert.equal(isPlaceholderMention("CHARACTER"), true);
assert.equal(isPlaceholderMention("characters"), true);
assert.equal(isPlaceholderMention("DEN"), false);

const template = `For EVERY @CHARACTER used in the scene, keep identity.
CHARACTER:
Use the attached @DEN character reference.
@DEN delivers the line.`;
const tplSeg = parsePromptMentions(template);
assert.deepEqual(
  tplSeg.filter((s) => s.type === "character").map((s) => s.name),
  ["DEN"],
);
assert.ok(tplSeg.some((s) => s.type === "text" && s.value.includes("@CHARACTER")));

const spaced = flowComposerSegments("@Teddy Ngo greets @DEN, then @teddy ngo waves.", {
  knownNames: ["DEN", "Teddy", "Teddy Ngo"],
  everyMention: true,
});
assert.deepEqual(names(spaced), ["Teddy Ngo", "DEN", "teddy ngo"]);
assert.equal(spaced[1].value, " greets ");
assert.equal(spaced[3].value, ", then ");
assert.equal(spaced[5].value, " waves.");

const every = flowComposerSegments("@DEN talks. @DEN laughs. Mail a@b.com, ask @CHARACTER.", { everyMention: true });
assert.deepEqual(names(every), ["DEN", "DEN"]);
assert.ok(every.some((s) => s.type === "text" && s.value.includes("a@b.com")));

const prefix = flowComposerSegments("@DENNIS runs.", { knownNames: ["DEN"], everyMention: true });
assert.deepEqual(names(prefix), ["DENNIS"]);

console.log("flow-mentions.test.mjs ok");
