// Any $-prefixed top-level key in a client-supplied update body is a
// MongoDB update operator ($set, $unset, $inc, $rename, etc.), never a
// field name. MongoDB only ever recognizes update operators at the TOP
// LEVEL of the document passed to updateOne()/findOneAndUpdate() - so a
// route that spreads req.body into its update payload and then deletes a
// few specific plain keys (homeId, createdBy, createdByName, createDate)
// only protects those exact top-level names. A caller can smuggle the same
// reassignment inside a nested operator instead - e.g.
// { status: "COMPLETED", $set: { homeId: "other-home" } } - which those
// delete calls never touch, since $set itself isn't one of the deleted
// keys and homeId here isn't a top-level key at all. MongoDB (via
// Mongoose, verified against this repo's actual Mongoose 5.13 against a
// real mongodb-memory-server instance) merges that nested $set into the
// update's effective $set and applies it verbatim, silently overriding the
// delete-based guards and letting an authenticated user move a record
// across tenants or rewrite its audit author.
//
// Rejecting any $-prefixed top-level key outright closes this off
// entirely: once none are present, nothing the client sends can be
// interpreted as an operator, so the existing per-field delete guards are
// sufficient again.
function containsMongoOperatorKey(obj) {
  return (
    !!obj &&
    typeof obj === "object" &&
    !Array.isArray(obj) &&
    Object.keys(obj).some((key) => key.startsWith("$"))
  );
}

// A key containing "." is a path into the document, not a field name: sent
// as { "shiftSummary.shift1": "x" }, Mongoose sets just that nested path, so
// a route that guards whole top-level sections (for example the signed-shift
// lock in utils/dailyProgressShiftLock.js) never sees it. No form field name
// contains a dot, so any such key, at any depth, is rejected.
// Nesting deeper than any form uses is treated as containing one (rejected),
// so the depth limit can't be used to slip a dotted key past.
function containsDottedKey(value, depth = 0) {
  if (value === null || typeof value !== "object") return false;
  if (depth > 20) return true;
  if (Array.isArray(value)) return value.some((v) => containsDottedKey(v, depth + 1));
  return Object.keys(value).some(
    (key) => key.includes(".") || containsDottedKey(value[key], depth + 1)
  );
}

const MONGO_OPERATOR_ERROR = "Invalid update payload.";

module.exports = { containsMongoOperatorKey, containsDottedKey, MONGO_OPERATOR_ERROR };
