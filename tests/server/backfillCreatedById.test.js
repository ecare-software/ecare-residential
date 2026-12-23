// scripts/backfillCreatedById.js: which older reports get their author's
// user id recorded, and which are left for manual review. Uses in-memory
// fakes - no database.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const { planBackfill, applyBackfill } = require("../../scripts/backfillCreatedById");

function matches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    const actual = doc[key];
    if (cond && typeof cond === "object") {
      if (cond.$in) return cond.$in.some((x) => (x === null ? actual == null : actual === x));
      if (cond.$regex) return new RegExp(cond.$regex, cond.$options).test(actual ?? "");
    }
    return actual === cond;
  });
}

function fakeModel(docs) {
  const q = (result) => ({ select: () => q(result), lean: () => Promise.resolve(result) });
  return {
    docs,
    find: (filter) => q(docs.filter((d) => matches(d, filter)).map((d) => ({ ...d }))),
    updateOne: async (filter, update) => {
      const doc = docs.find((d) => matches(d, filter));
      if (doc) Object.assign(doc, update.$set);
      return { n: doc ? 1 : 0, nModified: doc ? 1 : 0 };
    },
  };
}

const makeUsers = () =>
  fakeModel([
    { _id: "u-alice", email: "Alice@Home1.test", homeId: "home1" },
    { _id: "u-bob", email: "bob@home1.test", homeId: "home1" },
    { _id: "u-bob-home2", email: "bob@home1.test", homeId: "home2" },
    { _id: "u-dup1", email: "dup@home1.test", homeId: "home1" },
    { _id: "u-dup2", email: "dup@home1.test", homeId: "home1" },
  ]);

const makeReports = () =>
  fakeModel([
    { _id: "r-alice", createdBy: "alice@home1.test", homeId: "home1" },
    { _id: "r-bob", createdBy: "bob@home1.test", homeId: "home1", createdById: "" },
    { _id: "r-has-id", createdBy: "bob@home1.test", homeId: "home1", createdById: "u-someone" },
    { _id: "r-gone", createdBy: "left@home1.test", homeId: "home1" },
    { _id: "r-dup", createdBy: "dup@home1.test", homeId: "home1" },
    { _id: "r-no-author", homeId: "home1" },
    { _id: "r-regexy", createdBy: "a.ice@home1.test", homeId: "home1" },
  ]);

describe("backfillCreatedById", () => {
  test("matches a report to the one user in its home with that email, ignoring case", async () => {
    const { matched } = await planBackfill(makeReports(), makeUsers());
    assert.deepEqual(matched, [
      { reportId: "r-alice", userId: "u-alice" },
      { reportId: "r-bob", userId: "u-bob" },
    ]);
  });

  test("leaves reports that already have an id alone", async () => {
    const { matched, unresolved } = await planBackfill(makeReports(), makeUsers());
    const ids = [...matched, ...unresolved].map((r) => r.reportId);
    assert.ok(!ids.includes("r-has-id"));
  });

  test("never guesses: no match, several matches, or no author are left for review", async () => {
    const { unresolved } = await planBackfill(makeReports(), makeUsers());
    const reasons = Object.fromEntries(unresolved.map((u) => [u.reportId, u.reason]));
    assert.match(reasons["r-gone"], /no user/);
    assert.match(reasons["r-dup"], /2 users/);
    assert.match(reasons["r-no-author"], /no createdBy/);
    // The email is matched literally: "a.ice" must not match "alice".
    assert.match(reasons["r-regexy"], /no user/);
  });

  test("a dry run writes nothing", async () => {
    const reports = makeReports();
    await planBackfill(reports, makeUsers());
    assert.equal(reports.docs.find((d) => d._id === "r-alice").createdById, undefined);
  });

  test("apply writes the matched ids, and re-running changes nothing", async () => {
    const reports = makeReports();
    const users = makeUsers();
    const { matched } = await planBackfill(reports, users);
    assert.equal(await applyBackfill(reports, matched), 2);
    assert.equal(reports.docs.find((d) => d._id === "r-alice").createdById, "u-alice");
    assert.equal(reports.docs.find((d) => d._id === "r-has-id").createdById, "u-someone");
    const again = await planBackfill(reports, users);
    assert.equal(again.matched.length, 0);
    assert.equal(await applyBackfill(reports, matched), 0);
  });
});
