import assert from "node:assert/strict";
import {
  ensureFlowVideoPromptEnhancements,
  promptHasVoiceIdentityLock,
  promptMentionsFlowCast,
  MAM_RUOC_FLOW_CAST,
} from "../dist/film-prompt-text.js";

const V3_BASE = (who, sceneLine, dialogue, performance) => `SCENE:
${sceneLine}

CHARACTER:
Use the attached @${who} character reference.
Preserve facial identity.

LANGUAGE AND AUDIO:
All spoken dialogue must be in Vietnamese.
Natural Southern Vietnamese accent.

DIALOGUE:
${who} says:
"${dialogue}"

PERFORMANCE:
${performance}

CAMERA:
Fixed eye-level medium shot.

AUDIO:
Natural Vietnamese speech only.
Accurate lip synchronization.

VISUAL TEXT RESTRICTION:
ABSOLUTELY NO TEXT ON SCREEN.

No subtitles, no captions, no text on screen.`;

const cases = [
  ["Dì Oanh angry", "BAOANHMAMRUOC", "Dì Oanh snaps at @DEN in the kitchen.", '"Mày nói cái gì nữa?"', "Angry, sharp delivery."],
  ["Đen pitch", "DEN", "@DEN boasts about sales at the stall.", '"Hôm nay cháy hàng luôn!"', "Overconfident, grinning."],
  ["Chi Bò Cạp drama", "CHIBOCAP", "@CHIBOCAP reacts to gossip.", '"Trời ơi không thể tin được!"', "Dramatic wide eyes."],
  ["Khoa trouble", "KHOADAUBO", "@KHOADAUBO stirs trouble.", '"Để anh lo cho!"', "Mischievous smirk."],
  ["Bà Lan gossip", "BALANLOAPHUONG", "@BALANLOAPHUONG whispers to neighbors.", '"Nghe nói bên đó giận lắm!"', "Hushed, eager gossip."],
  ["Bà Thư drama", "BATHUDRAMA", "@BATHUDRAMA spreads neighborhood drama.", '"Cả phố phải biết chuyện này!"', "Theatrical indignation."],
];

for (const [label, tag, scene, line, perf] of cases) {
  const raw = V3_BASE(tag, scene, line, perf);
  assert.ok(promptMentionsFlowCast(raw), label);
  const out = ensureFlowVideoPromptEnhancements(raw);
  assert.ok(promptHasVoiceIdentityLock(out), `${label}: voice lock`);
  assert.match(out, new RegExp(`@${tag}`, "i"), `${label}: tag preserved`);
  assert.match(out, /@DEN|@BAOANHMAMRUOC|@CHIBOCAP|@KHOADAUBO|@BALANLOAPHUONG|@BATHUDRAMA/, `${label}: mentions kept`);
  const perfOnly = out.split(/\bPERFORMANCE\s*:/i)[1]?.split(/\bCAMERA\s*:/i)[0] ?? "";
  assert.doesNotMatch(perfOnly, /deep male voice|sweet female voice/i, `${label}: no invented voice clichés in PERFORMANCE`);
  assert.match(out, /COMEDY DIRECTION/i, `${label}: sitcom`);
  assert.match(out, /PERFORMANCE:/i, `${label}: performance section`);
  assert.match(out, /DIALOGUE DENSITY/i, `${label}: density`);
}

assert.equal(MAM_RUOC_FLOW_CAST.has("DEN"), true);

const noCast = ensureFlowVideoPromptEnhancements(V3_BASE("RandomGuy", "A stranger walks.", '"Xin chào"', "Neutral."));
assert.ok(!promptMentionsFlowCast(noCast) || promptHasVoiceIdentityLock(noCast));

console.log("film-prompt-enhance tests passed");