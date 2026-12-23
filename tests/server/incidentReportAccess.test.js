// Access rules for Incident Reports and Serious Incident Reports:
//   - every staff member can VIEW every report in their own home
//   - only the report's author or an admin-level role can EDIT it
//   - only an admin-level role can DELETE it
//   - nobody can see or touch another home's reports
//
// These run the real route handlers, the real auth-cookie verification
// (utils/authToken.js) and the real home check (resolveHomeScopedUser).
// Only the Mongoose models are replaced, by an in-memory fake, so no
// database is touched.
//
// Run with: npm test   (runs every tests/server/**/*.test.js via run.js)
//
// Kept runnable on the project's pinned Node 16 (.nvmrc; needs 16.18+ for
// node:test's describe/before hooks): run the file directly rather than via
// `node --test`, and use the http module rather than fetch.

const { describe, test: nodeTest } = require("node:test");

// Each suite's tests reseed the fake database themselves rather than via
// beforeEach: Node 16's node:test doesn't run a describe's beforeEach for
// tests inside nested describes.
const seeded = (seed) => (name, fn) =>
  nodeTest(name, async () => {
    seed();
    await fn();
  });
const assert = require("node:assert/strict");
const http = require("http");
const express = require("express");
const cookieParser = require("cookie-parser");

process.env.AUTH_TOKEN_SECRET = require("crypto").randomBytes(32).toString("hex");

const User = require("../../models/User");
const Client = require("../../models/Client");
const IncidentReport = require("../../models/IncidentReport");
const SeriousIncidentReport = require("../../models/SeriousIncidentReport");
const { signAuthToken } = require("../../utils/authToken");

// ---------------------------------------------------------------------------
// In-memory fake for the slice of the Mongoose query API these routes use.

function valueMatches(actual, cond) {
  if (cond instanceof RegExp) return cond.test(actual ?? "");
  if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date)) {
    return Object.entries(cond).every(([op, v]) => {
      switch (op) {
        case "$in": return v.some((x) => (x === null ? actual == null : actual === x));
        case "$ne": return actual !== v;
        case "$gt": return actual > v;
        case "$gte": return actual >= v;
        case "$lt": return actual < v;
        case "$lte": return actual <= v;
        case "$regex": return new RegExp(v, cond.$options || "").test(actual ?? "");
        case "$options": return true;
        default: throw new Error(`fake db: unsupported operator ${op}`);
      }
    });
  }
  return String(actual) === String(cond);
}

function docMatches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === "$or") return cond.some((f) => docMatches(doc, f));
    if (key === "$and") return cond.every((f) => docMatches(doc, f));
    return valueMatches(doc[key], cond);
  });
}

function query(resolve) {
  const q = {
    select: () => q,
    lean: () => q,
    sort: () => q,
    setOptions: () => q,
    exec: () => Promise.resolve().then(resolve),
    then: (ok, fail) => Promise.resolve().then(resolve).then(ok, fail),
  };
  return q;
}

function installFakeModel(Model) {
  const fake = { docs: [], calls: { findOne: [], find: [], updateOne: [], deleteOne: [] } };
  Model.findOne = (filter) => {
    fake.calls.findOne.push(filter);
    return query(() => {
      // Mongoose rejects an _id that isn't a valid ObjectId with a CastError.
      if (filter._id === "not-an-id") {
        throw Object.assign(new Error("Cast to ObjectId failed"), { name: "CastError" });
      }
      const doc = fake.docs.find((d) => docMatches(d, filter));
      return doc ? { ...doc } : null;
    });
  };
  Model.find = (filter) => {
    fake.calls.find.push(filter);
    // Simulates an unexpected failure inside a list handler.
    if (fake.failFind) throw new Error("simulated database failure");
    return query(() => fake.docs.filter((d) => docMatches(d, filter)).map((d) => ({ ...d })));
  };
  Model.updateOne = (filter, update) => {
    fake.calls.updateOne.push({ filter, update });
    const doc = fake.docs.find((d) => docMatches(d, filter));
    if (doc) Object.assign(doc, update);
    return Promise.resolve({ n: doc ? 1 : 0, nModified: doc ? 1 : 0, ok: 1 });
  };
  Model.deleteOne = (filter) => {
    fake.calls.deleteOne.push(filter);
    const i = fake.docs.findIndex((d) => docMatches(d, filter));
    if (i >= 0) fake.docs.splice(i, 1);
    return Promise.resolve({ deletedCount: i >= 0 ? 1 : 0, n: i >= 0 ? 1 : 0, ok: 1 });
  };
  Model.prototype.save = function save() {
    const doc = { ...this.toObject(), _id: String(this._id) };
    fake.docs.push(doc);
    return Promise.resolve(doc);
  };
  return fake;
}

// ---------------------------------------------------------------------------
// Users. "Youth Care Worker" stands in for any non-admin (direct care) title.

const SIG = [[{ x: 1, y: 1 }]];
const USERS = {
  alice: { _id: "u-alice", email: "alice@home1.test", firstName: "Alice", lastName: "A", jobTitle: "Youth Care Worker", homeId: "home1", signature: SIG },
  bob: { _id: "u-bob", email: "bob@home1.test", firstName: "Bob", lastName: "B", jobTitle: "Youth Care Worker", homeId: "home1", signature: SIG },
  sue: { _id: "u-sue", email: "sue@home1.test", firstName: "Sue", lastName: "S", jobTitle: "Supervisor", homeId: "home1", signature: SIG },
  otto: { _id: "u-otto", email: "otto@home2.test", firstName: "Otto", lastName: "O", jobTitle: "Youth Care Worker", homeId: "home2", signature: SIG },
  adminElsewhere: { _id: "u-ae", email: "ae@home2.test", firstName: "Ann", lastName: "E", jobTitle: "Admin", homeId: "home2", signature: SIG },
};

User.findOne = (filter) =>
  Promise.resolve(Object.values(USERS).find((u) => u.email === filter.email) || null);

const clients = installFakeModel(Client);
const ir = installFakeModel(IncidentReport);
const sir = installFakeModel(SeriousIncidentReport);

// Required only after the model statics are replaced.
const incidentReportRouter = require("../../routes/api/incidentReport");
const seriousIncidentReportRouter = require("../../routes/api/SeriousIncidentReport");

// Started at load rather than in a root-level before() hook, which Node 16's
// node:test doesn't run; unref() lets the process exit when the tests finish.
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/incidentReport", incidentReportRouter);
app.use("/api/seriousIncidentReport", seriousIncidentReportRouter);
const server = app.listen(0, "127.0.0.1");
server.unref();
const ready = new Promise((resolve) => server.once("listening", resolve)).then(
  () => `http://127.0.0.1:${server.address().port}`
);

async function call(method, path, { as, body } = {}) {
  const baseUrl = await ready;
  const headers = {};
  if (as) headers.Cookie = `authToken=${signAuthToken({ email: USERS[as].email })}`;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (payload !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = Buffer.byteLength(payload);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(baseUrl + path, { method, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => {
        let json;
        try {
          json = JSON.parse(text);
        } catch (e) {
          json = text;
        }
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.on("error", reject);
    // A handler that never responds (e.g. an unhandled async error) fails
    // the test instead of hanging the run.
    req.setTimeout(5000, () => req.destroy(new Error(`${method} ${path}: no response within 5s`)));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const SEARCH_ALL = "/none/none/none/none/none/none/none/none/none/null";

// ---------------------------------------------------------------------------

describe("Incident Report access", () => {
  const BASE = "/api/incidentReport";

  const test = seeded(() => {
    clients.docs = [{ _id: "c1", homeId: "home1", childMeta_name: "Kid One" }];
    ir.calls = { findOne: [], find: [], updateOne: [], deleteOne: [] };
    ir.docs = [
      { _id: "ir-alice", homeId: "home1", createdById: "u-alice", createdBy: USERS.alice.email, createdByName: "Alice A", childMeta_name: "Kid One", status: "IN PROGRESS", formType: "Incident Report", incident_explaination: "original" },
      // Author's email has since changed: still owned via createdById.
      { _id: "ir-alice-oldemail", homeId: "home1", createdById: "u-alice", createdBy: "alice.old@home1.test", createdByName: "Alice A", status: "IN PROGRESS", formType: "Incident Report", incident_explaination: "original" },
      // Legacy report from before createdById: owned via email.
      { _id: "ir-alice-done", homeId: "home1", createdBy: USERS.alice.email, createdByName: "Alice A", childMeta_name: "Kid One", status: "COMPLETED", formType: "Incident Report", incident_explaination: "original" },
      { _id: "ir-home2", homeId: "home2", createdBy: USERS.otto.email, createdByName: "Otto O", childMeta_name: "Kid Two", status: "COMPLETED", formType: "Incident Report" },
    ];
  });

  describe("viewing", () => {
    test("direct care staff see reports written by other staff in their home", async () => {
      const res = await call("GET", `${BASE}/home1`, { as: "bob" });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.map((r) => r._id).sort(), ["ir-alice", "ir-alice-done", "ir-alice-oldemail"]);
    });

    test("the search route also returns other staff's reports", async () => {
      const res = await call("GET", `${BASE}/home1${SEARCH_ALL}`, { as: "bob" });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.map((r) => r._id).sort(), ["ir-alice", "ir-alice-done", "ir-alice-oldemail"]);
    });

    test("another home's reports are never returned", async () => {
      const res = await call("GET", `${BASE}/home2`, { as: "otto" });
      assert.deepEqual(res.body.map((r) => r._id), ["ir-home2"]);
    });

    test("naming another home in the URL is rejected", async () => {
      const res = await call("GET", `${BASE}/home2`, { as: "bob" });
      assert.equal(res.status, 403);
    });

    test("listing requires a login", async () => {
      const res = await call("GET", `${BASE}/home1`);
      assert.equal(res.status, 401);
    });

    test("an unexpected error while listing returns 500 instead of hanging", async () => {
      ir.failFind = true;
      try {
        assert.equal((await call("GET", `${BASE}/home1`, { as: "bob" })).status, 500);
        assert.equal((await call("GET", `${BASE}/home1${SEARCH_ALL}`, { as: "bob" })).status, 500);
      } finally {
        ir.failFind = false;
      }
    });
  });

  describe("editing", () => {
    test("direct care staff cannot edit another staff member's report", async () => {
      for (const id of ["ir-alice", "ir-alice-oldemail", "ir-alice-done"]) {
        const res = await call("PUT", `${BASE}/home1/${id}`, {
          as: "bob",
          body: { incident_explaination: "changed by bob" },
        });
        assert.equal(res.status, 403, id);
      }
      assert.equal(ir.calls.updateOne.length, 0);
      assert.equal(ir.docs.find((d) => d._id === "ir-alice").incident_explaination, "original");
    });

    test("an email match alone doesn't grant ownership once createdById is set", async () => {
      ir.docs.push({ _id: "ir-x", homeId: "home1", createdById: "u-alice", createdBy: USERS.bob.email, status: "IN PROGRESS", formType: "Incident Report" });
      const res = await call("PUT", `${BASE}/home1/ir-x`, { as: "bob", body: { result: "x" } });
      assert.equal(res.status, 403);
    });

    test("direct care staff cannot reopen another staff member's completed report", async () => {
      const res = await call("PUT", `${BASE}/home1/ir-alice-done`, {
        as: "bob",
        body: { status: "IN PROGRESS" },
      });
      assert.equal(res.status, 403);
      assert.equal(ir.docs.find((d) => d._id === "ir-alice-done").status, "COMPLETED");
    });

    test("the author can edit their own report", async () => {
      const res = await call("PUT", `${BASE}/home1/ir-alice`, {
        as: "alice",
        body: { incident_explaination: "changed by alice" },
      });
      assert.equal(res.status, 200);
      assert.equal(ir.docs.find((d) => d._id === "ir-alice").incident_explaination, "changed by alice");
    });

    test("the author keeps edit access after their email changes", async () => {
      const res = await call("PUT", `${BASE}/home1/ir-alice-oldemail`, {
        as: "alice",
        body: { incident_explaination: "changed by alice" },
      });
      assert.equal(res.status, 200);
      assert.equal(ir.docs.find((d) => d._id === "ir-alice-oldemail").incident_explaination, "changed by alice");
    });

    test("the author's save of an older report records their id", async () => {
      const res = await call("PUT", `${BASE}/home1/ir-alice-done`, {
        as: "alice",
        body: { result: "changed" },
      });
      assert.equal(res.status, 200);
      assert.equal(ir.docs.find((d) => d._id === "ir-alice-done").createdById, "u-alice");
    });

    test("an admin's save of an older report doesn't take it over", async () => {
      const res = await call("PUT", `${BASE}/home1/ir-alice-done`, { as: "sue", body: { result: "changed" } });
      assert.equal(res.status, 200);
      assert.equal(ir.docs.find((d) => d._id === "ir-alice-done").createdById, undefined);
    });

    test("the request body can't reassign the author", async () => {
      const res = await call("PUT", `${BASE}/home1/ir-alice`, {
        as: "alice",
        body: { createdById: "u-bob", createdBy: USERS.bob.email, result: "x" },
      });
      assert.equal(res.status, 200);
      const doc = ir.docs.find((d) => d._id === "ir-alice");
      assert.equal(doc.createdById, "u-alice");
      assert.equal(doc.createdBy, USERS.alice.email);
    });

    test("an edit reads the stored report only once", async () => {
      const res = await call("PUT", `${BASE}/home1/ir-alice`, {
        as: "alice",
        body: { status: "IN PROGRESS", clientId: "c1", createDate: "2026-12-20T10:00:00.000Z", result: "x" },
      });
      assert.equal(res.status, 200);
      assert.equal(ir.calls.findOne.length, 1);
    });

    test("an admin-level role can edit anyone's report", async () => {
      const res = await call("PUT", `${BASE}/home1/ir-alice`, {
        as: "sue",
        body: { incident_explaination: "changed by supervisor" },
      });
      assert.equal(res.status, 200);
      assert.equal(ir.docs.find((d) => d._id === "ir-alice").incident_explaination, "changed by supervisor");
    });

    test("editing a report that doesn't exist returns 404", async () => {
      const res = await call("PUT", `${BASE}/home1/nope`, { as: "alice", body: { result: "x" } });
      assert.equal(res.status, 404);
    });

    test("a malformed report id returns 404, not a server error", async () => {
      const res = await call("PUT", `${BASE}/home1/not-an-id`, { as: "alice", body: { status: "IN PROGRESS" } });
      assert.equal(res.status, 404);
    });

    test("an admin from another home cannot edit this home's report", async () => {
      const res = await call("PUT", `${BASE}/home2/ir-alice`, {
        as: "adminElsewhere",
        body: { incident_explaination: "cross-home" },
      });
      assert.equal(res.status, 404);
      assert.equal(ir.docs.find((d) => d._id === "ir-alice").incident_explaination, "original");
    });

    test("editing requires a login", async () => {
      const res = await call("PUT", `${BASE}/home1/ir-alice`, { body: { result: "x" } });
      assert.equal(res.status, 401);
    });
  });

  describe("creating", () => {
    test("a new report records its author's id, whatever the body claims", async () => {
      const res = await call("POST", BASE, {
        as: "bob",
        body: { homeId: "home1", clientId: "c1", status: "IN PROGRESS", createdById: "u-alice", createdBy: USERS.alice.email },
      });
      assert.equal(res.status, 200);
      const saved = ir.docs[ir.docs.length - 1];
      assert.equal(saved.createdById, "u-bob");
      assert.equal(saved.createdBy, USERS.bob.email);
    });
  });

  describe("deleting", () => {
    test("direct care staff cannot delete a report, even their own", async () => {
      const res = await call("DELETE", `${BASE}/home1/ir-alice`, { as: "alice" });
      assert.equal(res.status, 403);
      assert.equal(ir.docs.length, 4);
    });

    test("an admin-level role can delete a report", async () => {
      const res = await call("DELETE", `${BASE}/home1/ir-alice`, { as: "sue" });
      assert.equal(res.status, 200);
      assert.ok(!ir.docs.some((d) => d._id === "ir-alice"));
    });
  });
});

describe("Serious Incident Report access", () => {
  const BASE = "/api/seriousIncidentReport";

  const test = seeded(() => {
    clients.docs = [{ _id: "c1", homeId: "home1", childMeta_name: "Kid One" }];
    sir.calls = { findOne: [], find: [], updateOne: [], deleteOne: [] };
    sir.docs = [
      // Current report: owned by createdById.
      { _id: "sir-alice", homeId: "home1", createdById: "u-alice", createdBy: USERS.alice.email, createdByName: "Alice A", clientId: "c1", childMeta_name: "Kid One", shift: "shift1", status: "IN PROGRESS", formType: "Serious Incident Report", createDate: new Date("2026-12-20T10:00:00Z"), result: "original" },
      // Author's email has since changed: still owned via createdById.
      { _id: "sir-alice-oldemail", homeId: "home1", createdById: "u-alice", createdBy: "alice.old@home1.test", createdByName: "Alice A", status: "COMPLETED", formType: "Serious Incident Report", result: "original" },
      // Legacy report with no createdById: owned via email.
      { _id: "sir-alice-legacy", homeId: "home1", createdBy: USERS.alice.email, createdByName: "Alice A", status: "IN PROGRESS", formType: "Serious Incident Report", result: "original" },
      { _id: "sir-home2", homeId: "home2", createdById: "u-otto", createdBy: USERS.otto.email, status: "COMPLETED", formType: "Serious Incident Report" },
    ];
  });

  describe("viewing", () => {
    test("direct care staff see reports written by other staff in their home", async () => {
      const res = await call("GET", `${BASE}/home1`, { as: "bob" });
      assert.equal(res.status, 200);
      assert.deepEqual(
        res.body.map((r) => r._id).sort(),
        ["sir-alice", "sir-alice-legacy", "sir-alice-oldemail"]
      );
    });

    test("the search route also returns other staff's reports", async () => {
      const res = await call("GET", `${BASE}/home1${SEARCH_ALL}`, { as: "bob" });
      assert.equal(res.status, 200);
      assert.equal(res.body.length, 3);
    });

    test("listing requires a login", async () => {
      assert.equal((await call("GET", `${BASE}/home1`)).status, 401);
      assert.equal((await call("GET", `${BASE}/home1${SEARCH_ALL}`)).status, 401);
    });

    test("an unexpected error while listing returns 500 instead of hanging", async () => {
      sir.failFind = true;
      try {
        assert.equal((await call("GET", `${BASE}/home1`, { as: "bob" })).status, 500);
        assert.equal((await call("GET", `${BASE}/home1${SEARCH_ALL}`, { as: "bob" })).status, 500);
      } finally {
        sir.failFind = false;
      }
    });

    test("naming another home in the URL is rejected", async () => {
      assert.equal((await call("GET", `${BASE}/home2`, { as: "bob" })).status, 403);
      assert.equal((await call("GET", `${BASE}/home2${SEARCH_ALL}`, { as: "bob" })).status, 403);
    });

    test("search text is matched literally, not run as a regex", async () => {
      await call("GET", `${BASE}/home1/Kid.*/none/none/none/none/none/none/none/none/null`, { as: "bob" });
      const filter = sir.calls.find[sir.calls.find.length - 1];
      assert.equal(filter.homeId, "home1");
      assert.equal(filter.childMeta_name.$regex, "Kid\\.\\*");
    });

    test("the Daily Progress Two reminder lookup still only counts the user's own reports", async () => {
      const res = await call("GET", `${BASE}/status/home1/c1/2026-12-20?shift=shift1`, { as: "bob" });
      assert.equal(res.status, 200);
      assert.equal(res.body.status, "none");
      const own = await call("GET", `${BASE}/status/home1/c1/2026-12-20?shift=shift1`, { as: "alice" });
      assert.equal(own.body.status, "draft");
      assert.equal(own.body.draft._id, "sir-alice");
    });
  });

  describe("editing", () => {
    test("direct care staff cannot edit another staff member's report", async () => {
      for (const id of ["sir-alice", "sir-alice-oldemail", "sir-alice-legacy"]) {
        const res = await call("PUT", `${BASE}/home1/${id}`, { as: "bob", body: { result: "changed by bob" } });
        assert.equal(res.status, 403, id);
      }
      assert.equal(sir.calls.updateOne.length, 0);
    });

    test("the author can edit their own report", async () => {
      const res = await call("PUT", `${BASE}/home1/sir-alice`, { as: "alice", body: { result: "changed by alice" } });
      assert.equal(res.status, 200);
      assert.equal(sir.docs.find((d) => d._id === "sir-alice").result, "changed by alice");
    });

    test("the author keeps edit access after their email changes", async () => {
      const res = await call("PUT", `${BASE}/home1/sir-alice-oldemail`, { as: "alice", body: { result: "changed" } });
      assert.equal(res.status, 200);
    });

    test("the author can edit an older report that has no createdById", async () => {
      const res = await call("PUT", `${BASE}/home1/sir-alice-legacy`, { as: "alice", body: { result: "changed" } });
      assert.equal(res.status, 200);
      assert.equal(sir.docs.find((d) => d._id === "sir-alice-legacy").createdById, "u-alice");
    });

    test("an admin's save of an older report doesn't take it over", async () => {
      const res = await call("PUT", `${BASE}/home1/sir-alice-legacy`, { as: "sue", body: { result: "changed" } });
      assert.equal(res.status, 200);
      assert.equal(sir.docs.find((d) => d._id === "sir-alice-legacy").createdById, undefined);
    });

    test("an admin-level role can edit anyone's report", async () => {
      const res = await call("PUT", `${BASE}/home1/sir-alice`, { as: "sue", body: { result: "changed by supervisor" } });
      assert.equal(res.status, 200);
      assert.equal(sir.docs.find((d) => d._id === "sir-alice").result, "changed by supervisor");
    });

    test("an admin from another home cannot edit this home's report", async () => {
      const res = await call("PUT", `${BASE}/home2/sir-alice`, { as: "adminElsewhere", body: { result: "x" } });
      assert.equal(res.status, 404);
    });

    test("a malformed report id returns 404, not a server error", async () => {
      const res = await call("PUT", `${BASE}/home1/not-an-id`, { as: "alice", body: { status: "IN PROGRESS" } });
      assert.equal(res.status, 404);
    });
  });

  describe("deleting", () => {
    test("deleting requires a login", async () => {
      const res = await call("DELETE", `${BASE}/home1/sir-alice`);
      assert.equal(res.status, 401);
      assert.equal(sir.docs.length, 4);
    });

    test("direct care staff cannot delete a report, even their own", async () => {
      const res = await call("DELETE", `${BASE}/home1/sir-alice`, { as: "alice" });
      assert.equal(res.status, 403);
      assert.equal(sir.docs.length, 4);
    });

    test("an admin cannot delete another home's report", async () => {
      const res = await call("DELETE", `${BASE}/home2/sir-alice`, { as: "adminElsewhere" });
      assert.equal(res.status, 404);
      assert.equal(sir.docs.length, 4);
    });

    test("an admin-level role can delete a report in their home", async () => {
      const res = await call("DELETE", `${BASE}/home1/sir-alice`, { as: "sue" });
      assert.equal(res.status, 200);
      assert.ok(!sir.docs.some((d) => d._id === "sir-alice"));
    });
  });
});
