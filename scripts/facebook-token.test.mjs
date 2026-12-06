import assert from "node:assert/strict";
import { isFacebookTokenExpiredMessage } from "../dist/publish-api/facebook.js";

assert.ok(isFacebookTokenExpiredMessage("Error validating access token: Session has expired on Monday, 23-Nov-26"));
assert.ok(isFacebookTokenExpiredMessage("OAuthException code 190"));
assert.ok(!isFacebookTokenExpiredMessage("permission denied"));

console.log("facebook-token.test.mjs OK");