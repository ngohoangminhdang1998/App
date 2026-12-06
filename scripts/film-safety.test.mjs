import assert from "node:assert/strict";
import {
  buildSafeFallbackPrompt,
  classifyFlowError,
  injectGlobalSafetyContext,
  maxAutoRetries,
  preflightScene,
  primaryDialogueLine,
} from "../dist/film-safety.js";

assert.match(injectGlobalSafetyContext("hello"), /GLOBAL SAFETY AND FICTIONAL CHARACTER CONTEXT/);
assert.equal(injectGlobalSafetyContext(injectGlobalSafetyContext("x")), injectGlobalSafetyContext("x"));

assert.equal(
  classifyFlowError('This prompt might violate our policies about generating prominent people'),
  "PROMINENT_PERSON_REFERENCE",
);
assert.equal(classifyFlowError("Timed out after 240s"), "TECHNICAL_FAILURE");
assert.equal(maxAutoRetries("PROMINENT_PERSON_REFERENCE"), 0);
assert.equal(maxAutoRetries("TECHNICAL_FAILURE"), 2);

const sample = `=== SCENE 001 ===
SCENE: comedy
CHARACTER: Use the attached @DEN character reference.
OUTFIT MUST REMAIN 100% IDENTICAL TO THE CHARACTER REFERENCE.
Only @DEN is visible.
DIALOGUE:
"Xin chào mọi người!"
LANGUAGE AND AUDIO:
All spoken dialogue must be in Vietnamese.
No English speech.
VISUAL TEXT RESTRICTION:
ABSOLUTELY NO TEXT ON SCREEN.
No subtitles, no captions, no text on screen.
Clearly fictional comedy sketch.`;

const pre = preflightScene({ prompt: sample, sceneNumber: 1, referenceNames: ["DEN"], strictCharacters: true });
assert.equal(pre.valid, true);

assert.equal(primaryDialogueLine(sample), "Xin chào mọi người!");

const fb = buildSafeFallbackPrompt({ prompt: sample, characterTag: "DEN" });
assert.match(fb, /@DEN/);
assert.match(fb, /fictional comedy scene/i);

console.log("film-safety tests passed");