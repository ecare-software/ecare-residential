// Shared harness for the server route tests: an in-memory fake for the
// Mongoose models, a set of test users, and a tiny HTTP client. Route
// handlers, auth-cookie verification (utils/authToken.js) and the home check
// (resolveHomeScopedUser) are all real; only the database is faked.
//
// Kept runnable on the project's pinned Node 16 (.nvmrc; needs 16.18+ for
// node:test's describe): uses the http module rather than fetch, and no
// root-level hooks.

const { test: nodeTest } = require("node:test");
const http = require("http");
const express = require("express");
const cookieParser = require("cookie-parser");

process.env.AUTH_TOKEN_SECRET = require("crypto").randomBytes(32).toString("hex");

const User = require("../../models/User");
const { signAuthToken } = require("../../utils/authToken");

// Each suite's tests reseed the fake database themselves rather than via
// beforeEach: Node 16's node:test doesn't run a describe's beforeEach for
// tests inside nested describes.
const seeded = (seed) => (name, fn) =>
  nodeTest(name, async () => {
    seed();
    await fn();
  });

// ---------------------------------------------------------------------------
// In-memory fake for the slice of the Mongoose query API these routes use.

function valueMatches(actual, cond) {
  // As in MongoDB, null matches a missing field too.
  if (cond === null) return actual == null;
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
  const fake = { docs: [], failFind: false, calls: { findOne: [], find: [], updateOne: [], deleteOne: [] } };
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
  Model.findOneAndUpdate = (filter, update) => {
    fake.calls.updateOne.push({ filter, update });
    const doc = fake.docs.find((d) => docMatches(d, filter));
    if (doc) Object.assign(doc, JSON.parse(JSON.stringify(update)));
    return query(() => (doc ? { ...doc } : null));
  };
  Model.deleteOne = (filter) => {
    fake.calls.deleteOne.push(filter);
    if (filter._id === "not-an-id") {
      return Promise.reject(Object.assign(new Error("Cast to ObjectId failed"), { name: "CastError" }));
    }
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

// Starts an app with the given { mountPath: router } routes and returns
// call(method, path, { as, body }) for making requests as one of USERS.
// Started at load rather than in a root-level before() hook, which Node 16's
// node:test doesn't run; unref() lets the process exit when the tests finish.
// Require routers only after installFakeModel has replaced their models.
function startServer(routes) {
  const app = express();
  app.use(express.json({ limit: "25mb" }));
  app.use(cookieParser());
  Object.entries(routes).forEach(([mountPath, router]) => app.use(mountPath, router));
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

  return call;
}

module.exports = { seeded, installFakeModel, USERS, SIG, startServer };
