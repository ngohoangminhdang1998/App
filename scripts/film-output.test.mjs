import assert from "node:assert/strict";
import { filmFolderName } from "../dist/film-output.js";

assert.equal(filmFolderName("0001", "Tại sao lại vậy ?"), "0001 - Tại sao lại vậy ?");
assert.equal(filmFolderName("0001", ""), "0001");
assert.equal(filmFolderName("0001", "a/b:c"), "0001 - a b - c");
assert.equal(filmFolderName("0002", "  Hook   "), "0002 - Hook");

console.log("film-output.test.mjs ok");
