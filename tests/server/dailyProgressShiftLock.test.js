// Daily Progress Note Two: once a shift is signed, its entries are locked.
//   - direct care staff can't change a signed shift's data
//   - admin-level roles still can
//   - nobody can clear or replace a saved signature
//   - unsigned shifts stay editable by everyone
//
// Runs the real PUT route, auth and home check against an in-memory fake
// database - see helpers.js.

const { describe } = require("node:test");
const assert = require("node:assert/strict");

const DailyReport = require("../../models/DailyProgressNoteTwo");
const { applySignedShiftLock, signedShifts } = require("../../utils/dailyProgressShiftLock");
const { seeded, installFakeModel, startServer } = require("./helpers");

const reports = installFakeModel(DailyReport);
const call = startServer({
  "/api/dailyProgressNoteTwo": require("../../routes/api/dailyProgressNoteTwo"),
});

const SIG_IMG = "data:image/png;base64," + "A".repeat(200);
const OTHER_IMG = "data:image/png;base64," + "B".repeat(200);
const URL_ = "/api/dailyProgressNoteTwo/home1/dp-1";

// AM (shift1) signed; PM (shift2) and NOC (shift3) not.
const storedReport = (extra = {}) => ({
  _id: "dp-1",
  homeId: "home1",
  createdBy: "alice@home1.test",
  child: { childId: "c1", name: "Kid One" },
  status: "IN_PROGRESS",
  shiftCount: 3,
  levelOfPrecaution: {
    staffInitials: { shift1: "AA", shift2: "", shift3: "" },
    visuals: { shift1: true, shift2: false, shift3: false },
  },
  dailyIntake: { breakfast: { shift1: "Yes", shift2: "", shift3: "" } },
  residentBehaviorPerformance: {
    temperOutburst: { shift1: true, shift2: false, shift3: false },
  },
  shiftSummary: { shift1: "AM summary", shift2: "", shift3: "" },
  timeline: [
    { timeLabel: "9:00PM", shift1: "AA", shift2: "", shift3: "" },
    { timeLabel: "9:15PM", shift1: "AA", shift2: "", shift3: "" },
  ],
  clothingDescription: { shirtBottoms: "blue shirt", shoes: "", other: "" },
  signatureSection: {
    signatures: [SIG_IMG, "", ""],
    initials: ["AA", "", ""],
    titles: ["Youth Care Worker", "", ""],
    selectedShifts: ["AM", "", ""],
  },
  ...extra,
});

// What the form sends: every section whole, here with every shift's values
// changed.
const fullSave = (extra = {}) => ({
  status: "IN_PROGRESS",
  shiftCount: 3,
  levelOfPrecaution: {
    staffInitials: { shift1: "XX", shift2: "BB", shift3: "" },
    visuals: { shift1: false, shift2: true, shift3: false },
  },
  dailyIntake: { breakfast: { shift1: "Refused", shift2: "Yes", shift3: "" } },
  residentBehaviorPerformance: {
    temperOutburst: { shift1: false, shift2: true, shift3: false },
  },
  shiftSummary: { shift1: "rewritten", shift2: "PM summary", shift3: "" },
  timeline: [
    { timeLabel: "9:00PM", shift1: "XX", shift2: "BB", shift3: "" },
    { timeLabel: "9:15PM", shift1: "XX", shift2: "BB", shift3: "" },
  ],
  clothingDescription: { shirtBottoms: "red shirt", shoes: "", other: "" },
  signatureSection: {
    signatures: ["", "", ""],
    initials: ["", "", ""],
    titles: ["", "", ""],
    selectedShifts: ["", "", ""],
  },
  ...extra,
});

const stored = () => reports.docs.find((d) => d._id === "dp-1");

describe("Daily Progress Two signed-shift lock (route)", () => {
  const test = seeded(() => {
    reports.calls = { findOne: [], find: [], updateOne: [], deleteOne: [] };
    reports.docs = [storedReport()];
  });

  test("direct care staff can't change a signed shift's entries", async () => {
    const res = await call("PUT", URL_, { as: "bob", body: fullSave() });
    assert.equal(res.status, 200);
    const doc = stored();
    assert.equal(doc.levelOfPrecaution.staffInitials.shift1, "AA");
    assert.equal(doc.levelOfPrecaution.visuals.shift1, true);
    assert.equal(doc.dailyIntake.breakfast.shift1, "Yes");
    assert.equal(doc.residentBehaviorPerformance.temperOutburst.shift1, true);
    assert.equal(doc.shiftSummary.shift1, "AM summary");
    assert.deepEqual(doc.timeline.map((e) => e.shift1), ["AA", "AA"]);
  });

  test("unsigned shifts stay editable by direct care staff", async () => {
    await call("PUT", URL_, { as: "bob", body: fullSave() });
    const doc = stored();
    assert.equal(doc.levelOfPrecaution.staffInitials.shift2, "BB");
    assert.equal(doc.levelOfPrecaution.visuals.shift2, true);
    assert.equal(doc.dailyIntake.breakfast.shift2, "Yes");
    assert.equal(doc.shiftSummary.shift2, "PM summary");
    assert.deepEqual(doc.timeline.map((e) => e.shift2), ["BB", "BB"]);
  });

  test("the shared clothing description stays editable", async () => {
    await call("PUT", URL_, { as: "bob", body: fullSave() });
    assert.equal(stored().clothingDescription.shirtBottoms, "red shirt");
  });

  test("the author of the signed shift can't change it either", async () => {
    await call("PUT", URL_, { as: "alice", body: fullSave() });
    assert.equal(stored().shiftSummary.shift1, "AM summary");
  });

  test("an admin-level role can still change a signed shift's entries", async () => {
    // Their form was opened after AM signed, so it sends AM's signature back.
    const res = await call("PUT", URL_, { as: "sue", body: fullSave({ signatureSection: storedReport().signatureSection }) });
    assert.equal(res.status, 200);
    const doc = stored();
    assert.equal(doc.shiftSummary.shift1, "rewritten");
    assert.equal(doc.levelOfPrecaution.visuals.shift1, false);
    assert.deepEqual(doc.timeline.map((e) => e.shift1), ["XX", "XX"]);
  });

  test("nobody can clear or replace a saved signature, admins included", async () => {
    for (const who of ["bob", "sue"]) {
      await call("PUT", URL_, {
        as: who,
        body: fullSave({
          signatureSection: {
            signatures: [OTHER_IMG, "", ""],
            initials: ["ZZ", "", ""],
            titles: ["Admin", "", ""],
            selectedShifts: ["AM", "", ""],
          },
        }),
      });
      const sig = stored().signatureSection;
      assert.equal(sig.signatures[0], SIG_IMG, who);
      assert.equal(sig.initials[0], "AA", who);
      assert.equal(sig.titles[0], "Youth Care Worker", who);
    }
  });

  test("the next shift can still sign", async () => {
    await call("PUT", URL_, {
      as: "bob",
      body: fullSave({
        signatureSection: {
          signatures: ["", OTHER_IMG, ""],
          initials: ["", "BB", ""],
          titles: ["", "Youth Care Worker", ""],
          selectedShifts: ["", "PM", ""],
        },
      }),
    });
    const sig = stored().signatureSection;
    assert.equal(sig.signatures[0], SIG_IMG);
    assert.equal(sig.signatures[1], OTHER_IMG);
    assert.equal(sig.initials[1], "BB");
  });

  test("a stale save that leaves out rows doesn't erase the signed shift's entries", async () => {
    await call("PUT", URL_, {
      as: "bob",
      body: {
        status: "IN_PROGRESS",
        residentBehaviorPerformance: {},
        timeline: [{ timeLabel: "9:00PM", shift1: "", shift2: "BB", shift3: "" }],
        signatureSection: { signatures: [], initials: [], titles: [], selectedShifts: [] },
      },
    });
    const doc = stored();
    assert.equal(doc.residentBehaviorPerformance.temperOutburst.shift1, true);
    assert.deepEqual(
      doc.timeline.map((e) => [e.timeLabel, e.shift1]),
      [["9:00PM", "AA"], ["9:15PM", "AA"]]
    );
    assert.equal(doc.signatureSection.signatures[0], SIG_IMG);
  });

  test("a stored AM signature plus a new PM signature completes the report", async () => {
    const res = await call("PUT", URL_, {
      as: "bob",
      body: fullSave({
        status: "COMPLETED",
        signatureSection: {
          signatures: ["", OTHER_IMG, ""],
          initials: ["", "BB", ""],
          titles: ["", "Youth Care Worker", ""],
          selectedShifts: ["", "PM", ""],
        },
      }),
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(stored().status, "COMPLETED");
  });

  test("direct care staff can't hide a signed NOC shift by switching to two shifts", async () => {
    reports.docs = [
      storedReport({
        signatureSection: {
          signatures: ["", "", SIG_IMG],
          initials: ["", "", "CC"],
          titles: ["", "", "Youth Care Worker"],
          selectedShifts: ["", "", "NOC"],
        },
      }),
    ];
    await call("PUT", URL_, { as: "bob", body: fullSave({ shiftCount: 2 }) });
    assert.equal(stored().shiftCount, 3);
    await call("PUT", URL_, { as: "sue", body: fullSave({ shiftCount: 2 }) });
    assert.equal(stored().shiftCount, 2);
  });

  test("with no signatures, every shift is editable", async () => {
    reports.docs = [
      storedReport({
        signatureSection: { signatures: ["", "", ""], initials: [], titles: [], selectedShifts: [] },
      }),
    ];
    await call("PUT", URL_, { as: "bob", body: fullSave() });
    assert.equal(stored().shiftSummary.shift1, "rewritten");
  });

  test("a missing or malformed report id returns 404", async () => {
    assert.equal((await call("PUT", "/api/dailyProgressNoteTwo/home1/nope", { as: "bob", body: fullSave() })).status, 404);
    assert.equal((await call("PUT", "/api/dailyProgressNoteTwo/home1/not-an-id", { as: "bob", body: fullSave() })).status, 404);
  });

  test("another home's report can't be edited", async () => {
    const res = await call("PUT", "/api/dailyProgressNoteTwo/home2/dp-1", { as: "otto", body: fullSave() });
    assert.equal(res.status, 404);
    assert.equal(stored().shiftSummary.shift2, "");
  });
});

describe("applySignedShiftLock (unit)", () => {
  const test = seeded(() => {});

  test("signedShifts reads saved signature images by slot", () => {
    assert.deepEqual(signedShifts({ signatures: [SIG_IMG, "", SIG_IMG] }), ["shift1", "shift3"]);
    assert.deepEqual(signedShifts({ signatures: ["data:image/png;base64,short", "not an image"] }), []);
    assert.deepEqual(signedShifts(undefined), []);
  });

  test("leaves the request alone when no shift is signed", () => {
    const updates = fullSave();
    const before = JSON.stringify(updates);
    applySignedShiftLock(updates, storedReport({ signatureSection: { signatures: [] } }), false);
    assert.equal(JSON.stringify(updates), before);
  });

  test("a signed shift with no stored value falls back to the field's default", () => {
    const updates = { shiftSummary: { shift1: "sneaked in", shift2: "ok" } };
    applySignedShiftLock(updates, storedReport({ shiftSummary: undefined }), false);
    assert.ok(!("shift1" in updates.shiftSummary));
    assert.equal(updates.shiftSummary.shift2, "ok");
  });

  test("doesn't add sections the request didn't send", () => {
    const updates = { status: "IN_PROGRESS" };
    applySignedShiftLock(updates, storedReport(), false);
    assert.deepEqual(Object.keys(updates), ["status"]);
  });

  test("doesn't modify the caller's original section objects", () => {
    const body = fullSave();
    const updates = { ...body };
    applySignedShiftLock(updates, storedReport(), false);
    assert.equal(body.shiftSummary.shift1, "rewritten");
  });
});

describe("Daily Progress Two signed-shift lock: requests that try to get round it", () => {
  const test = seeded(() => {
    reports.calls = { findOne: [], find: [], updateOne: [], deleteOne: [] };
    reports.docs = [storedReport()];
  });

  test("dotted keys are rejected, so they can't set a signed shift's value or signature directly", async () => {
    for (const body of [
      { "shiftSummary.shift1": "rewritten" },
      { "signatureSection.signatures.0": "" },
      { levelOfPrecaution: { "visuals.shift1": false } },
      { timeline: [{ "x.y": 1 }] },
    ]) {
      const res = await call("PUT", URL_, { as: "bob", body });
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal(reports.calls.updateOne.length, 0);
    assert.equal(stored().shiftSummary.shift1, "AM summary");
    assert.equal(stored().signatureSection.signatures[0], SIG_IMG);
  });

  test("a section sent as null keeps the signed shift's values", async () => {
    const res = await call("PUT", URL_, {
      as: "bob",
      body: { shiftSummary: null, timeline: null, dailyIntake: "nope" },
    });
    assert.equal(res.status, 200);
    const doc = stored();
    assert.equal(doc.shiftSummary.shift1, "AM summary");
    assert.deepEqual(doc.timeline.map((e) => e.shift1), ["AA", "AA"]);
    assert.equal(doc.dailyIntake.breakfast.shift1, "Yes");
  });

  test("a row sent as null keeps the signed shift's values", async () => {
    await call("PUT", URL_, {
      as: "bob",
      body: { levelOfPrecaution: { visuals: null, staffInitials: "x" } },
    });
    const doc = stored();
    assert.equal(doc.levelOfPrecaution.visuals.shift1, true);
    assert.equal(doc.levelOfPrecaution.staffInitials.shift1, "AA");
  });

  test("a signatureSection sent as null keeps saved signatures, admins included", async () => {
    for (const who of ["bob", "sue"]) {
      await call("PUT", URL_, { as: who, body: { signatureSection: null } });
      assert.equal(stored().signatureSection.signatures[0], SIG_IMG, who);
      assert.equal(stored().signatureSection.initials[0], "AA", who);
    }
  });

  test("an admin can still clear a signed shift's section", async () => {
    await call("PUT", URL_, { as: "sue", body: { shiftSummary: null } });
    assert.equal(stored().shiftSummary, null);
  });

  test("a save that read the report before another save signed it doesn't wipe that signature", async () => {
    const original = DailyReport.findOneAndUpdate;
    let raced = false;
    DailyReport.findOneAndUpdate = (filter, update, opts) => {
      if (!raced) {
        // PM's signature lands between this save's read and its write.
        raced = true;
        const doc = stored();
        doc.signatureSection = {
          ...doc.signatureSection,
          signatures: [SIG_IMG, OTHER_IMG, ""],
          initials: ["AA", "BB", ""],
        };
        doc.shiftSummary = { ...doc.shiftSummary, shift2: "PM summary" };
        doc.lastEditDate = new Date().toISOString();
      }
      return original(filter, update, opts);
    };
    try {
      const res = await call("PUT", URL_, { as: "bob", body: fullSave({ shiftSummary: { shift1: "", shift2: "stale", shift3: "" } }) });
      assert.equal(res.status, 200);
    } finally {
      DailyReport.findOneAndUpdate = original;
    }
    const doc = stored();
    assert.equal(doc.signatureSection.signatures[1], OTHER_IMG);
    assert.equal(doc.signatureSection.initials[1], "BB");
    assert.equal(doc.shiftSummary.shift2, "PM summary");
    assert.equal(reports.calls.findOne.length, 2, "re-read after the conflict");
  });

  test("a report that keeps changing during a save returns 409 and writes nothing", async () => {
    const original = DailyReport.findOneAndUpdate;
    DailyReport.findOneAndUpdate = (filter, update, opts) => {
      stored().lastEditDate = new Date(Date.now() + Math.random() * 1e6).toISOString();
      return original(filter, update, opts);
    };
    try {
      const res = await call("PUT", URL_, { as: "bob", body: fullSave() });
      assert.equal(res.status, 409);
    } finally {
      DailyReport.findOneAndUpdate = original;
    }
    assert.equal(stored().shiftSummary.shift2, "");
  });

  test("a save reads the report once, createDate included", async () => {
    await call("PUT", URL_, {
      as: "bob",
      body: fullSave({ createDate: "2026-12-01T10:00:00.000Z" }),
    });
    assert.equal(reports.calls.findOne.length, 1);
  });

  test("an admin's createDate change still records the original date", async () => {
    reports.docs = [storedReport({ createDate: "2026-12-02T10:00:00.000Z" })];
    const res = await call("PUT", URL_, {
      as: "sue",
      body: fullSave({ createDate: "2026-12-01T10:00:00.000Z" }),
    });
    assert.equal(res.status, 200);
    const doc = stored();
    assert.equal(new Date(doc.createDate).toISOString(), "2026-12-01T10:00:00.000Z");
    assert.equal(new Date(doc.originalCreateDate).toISOString(), "2026-12-02T10:00:00.000Z");
  });
});

describe("pinShiftInTimeline order (unit)", () => {
  const test = seeded(() => {});

  test("restored timeline rows go back in their stored position", () => {
    const existing = storedReport({
      timeline: [
        { timeLabel: "7:00AM", shift1: "AA" },
        { timeLabel: "7:15AM", shift1: "AA" },
        { timeLabel: "7:30AM", shift1: "AA" },
        { timeLabel: "7:45AM", shift1: "AA" },
      ],
    });
    const updates = {
      timeline: [
        { timeLabel: "7:15AM", shift2: "BB" },
        { timeLabel: "7:45AM", shift2: "BB" },
      ],
    };
    applySignedShiftLock(updates, existing, false);
    assert.deepEqual(
      updates.timeline.map((e) => e.timeLabel),
      ["7:00AM", "7:15AM", "7:30AM", "7:45AM"]
    );
    assert.deepEqual(updates.timeline.map((e) => e.shift1), ["AA", "AA", "AA", "AA"]);
    assert.equal(updates.timeline[1].shift2, "BB");
  });
});

describe("Daily Progress Two delete", () => {
  const test = seeded(() => {
    reports.calls = { findOne: [], find: [], updateOne: [], deleteOne: [] };
    reports.docs = [storedReport()];
  });

  test("requires login", async () => {
    const res = await call("DELETE", "/api/dailyProgressNoteTwo/home1/dp-1/");
    assert.equal(res.status, 401);
    assert.equal(reports.docs.length, 1);
    assert.equal(reports.calls.deleteOne.length, 0);
  });

  test("direct care staff can't delete, the author included", async () => {
    for (const who of ["bob", "alice"]) {
      const res = await call("DELETE", "/api/dailyProgressNoteTwo/home1/dp-1/", { as: who });
      assert.equal(res.status, 403, who);
    }
    assert.equal(reports.docs.length, 1);
    assert.equal(reports.calls.deleteOne.length, 0);
  });

  test("an admin-level role of the report's home can delete it", async () => {
    const res = await call("DELETE", "/api/dailyProgressNoteTwo/home1/dp-1/", { as: "sue" });
    assert.equal(res.status, 200);
    assert.equal(reports.docs.length, 0);
  });

  test("another home's admin can't delete it, even naming their own home", async () => {
    assert.equal((await call("DELETE", "/api/dailyProgressNoteTwo/home1/dp-1/", { as: "adminElsewhere" })).status, 403);
    const res = await call("DELETE", "/api/dailyProgressNoteTwo/home2/dp-1/", { as: "adminElsewhere" });
    assert.equal(res.body.deletedCount, 0);
    assert.equal(reports.docs.length, 1);
  });

  test("a malformed id returns 404", async () => {
    const res = await call("DELETE", "/api/dailyProgressNoteTwo/home1/not-an-id/", { as: "sue" });
    assert.equal(res.status, 404);
  });
});

describe("Daily Progress Two completion needs the AM and PM signatures", () => {
  const test = seeded(() => {
    reports.calls = { findOne: [], find: [], updateOne: [], deleteOne: [] };
    reports.docs = [];
  });

  const slot = (img, shift) => (img ? { img, initials: "ZZ", title: "Youth Care Worker", shift } : null);
  const section = (am, pm, noc) => {
    const slots = [slot(am, "AM"), slot(pm, "PM"), slot(noc, "NOC")];
    return {
      signatures: slots.map((x) => (x ? x.img : "")),
      initials: slots.map((x) => (x ? x.initials : "")),
      titles: slots.map((x) => (x ? x.title : "")),
      selectedShifts: slots.map((x) => (x ? x.shift : "")),
    };
  };
  const cases = [
    ["no signatures", section(null, null, null), 3, false],
    ["AM only", section(SIG_IMG, null, null), 3, false],
    ["PM only", section(null, SIG_IMG, null), 3, false],
    ["NOC only", section(null, null, SIG_IMG), 3, false],
    ["AM and NOC", section(SIG_IMG, null, SIG_IMG), 3, false],
    ["PM and NOC", section(null, SIG_IMG, SIG_IMG), 3, false],
    ["AM only, 2-shift report", section(SIG_IMG, null, null), 2, false],
    ["AM and PM", section(SIG_IMG, SIG_IMG, null), 3, true],
    ["AM and PM, 2-shift report", section(SIG_IMG, SIG_IMG, null), 2, true],
    ["all three", section(SIG_IMG, SIG_IMG, SIG_IMG), 3, true],
  ];

  for (const [name, signatureSection, shiftCount, ok] of cases) {
    test(`update to COMPLETED with ${name}: ${ok ? "allowed" : "refused"}`, async () => {
      reports.docs = [storedReport({ signatureSection: section(null, null, null), shiftCount })];
      const res = await call("PUT", URL_, {
        as: "bob",
        body: { status: "COMPLETED", shiftCount, signatureSection },
      });
      assert.equal(res.status, ok ? 200 : 400, JSON.stringify(res.body));
      assert.equal(stored().status, ok ? "COMPLETED" : "IN_PROGRESS");
      if (!ok) assert.match(res.body.error, /AM and PM shifts must both be signed/);
    });

    test(`create as COMPLETED with ${name}: ${ok ? "allowed" : "refused"}`, async () => {
      const res = await call("POST", "/api/dailyProgressNoteTwo", {
        as: "bob",
        body: {
          homeId: "home1",
          child: { childId: "c1", name: "Kid One" },
          status: "COMPLETED",
          shiftCount,
          signatureSection,
        },
      });
      assert.equal(res.status === 400, !ok, JSON.stringify(res.body));
      assert.equal(reports.docs.length, ok ? 1 : 0);
    });
  }

  test("a signature missing its initials or title doesn't count", async () => {
    const signatureSection = section(SIG_IMG, SIG_IMG, null);
    signatureSection.initials[1] = "";
    reports.docs = [storedReport({ signatureSection: section(null, null, null) })];
    const res = await call("PUT", URL_, { as: "bob", body: { status: "COMPLETED", signatureSection } });
    assert.equal(res.status, 400);
  });

  test("a report already COMPLETED with only AM signed can still be approved and saved", async () => {
    reports.docs = [storedReport({ status: "COMPLETED" })]; // AM signed only (the old rule)
    // The approval PUT sends only approval fields.
    let res = await call("PUT", URL_, { as: "sue", body: { approved: true, approvedBy: "sue@home1.test", approvedByName: "Sue S" } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(stored().approved, true);
    // Staff resubmitting it (Submit sends status COMPLETED) aren't blocked either.
    res = await call("PUT", URL_, { as: "bob", body: fullSave({ status: "COMPLETED" }) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(stored().status, "COMPLETED");
  });

  test("a report already COMPLETED still needs at least one signature", async () => {
    reports.docs = [storedReport({ status: "COMPLETED", signatureSection: section(null, null, null) })];
    const res = await call("PUT", URL_, { as: "sue", body: { approved: true } });
    assert.equal(res.status, 400);
  });

  test("a report moving to COMPLETED with only AM signed is still refused", async () => {
    reports.docs = [storedReport()]; // IN_PROGRESS, AM signed
    const res = await call("PUT", URL_, { as: "bob", body: fullSave({ status: "COMPLETED" }) });
    assert.equal(res.status, 400);
    assert.equal(stored().status, "IN_PROGRESS");
  });

  test("drafts can still be saved with signatures missing", async () => {
    reports.docs = [storedReport({ signatureSection: section(null, null, null) })];
    const res = await call("PUT", URL_, { as: "bob", body: fullSave({ status: "IN_PROGRESS" }) });
    assert.equal(res.status, 200);
  });
});

describe("Daily Progress Two: stale admin forms, child, depth and timeline", () => {
  const test = seeded(() => {
    reports.calls = { findOne: [], find: [], updateOne: [], deleteOne: [] };
    reports.docs = [storedReport()];
  });
  // What a form opened before AM was signed sends back: no AM signature.
  const staleSignatures = { signatures: ["", "", ""], initials: ["", "", ""], titles: ["", "", ""], selectedShifts: ["", "", ""] };

  test("an admin's form opened before a shift was signed doesn't overwrite that shift", async () => {
    const res = await call("PUT", URL_, {
      as: "sue",
      body: fullSave({
        signatureSection: staleSignatures,
        shiftSummary: { shift1: "", shift2: "admin PM note", shift3: "" },
        timeline: [{ timeLabel: "9:00PM", shift1: "", shift2: "SS", shift3: "" }],
      }),
    });
    assert.equal(res.status, 200);
    const doc = stored();
    assert.equal(doc.shiftSummary.shift1, "AM summary");
    assert.equal(doc.levelOfPrecaution.visuals.shift1, true);
    assert.deepEqual(doc.timeline.map((e) => [e.timeLabel, e.shift1]), [["9:00PM", "AA"], ["9:15PM", "AA"]]);
    assert.equal(doc.shiftSummary.shift2, "admin PM note", "the admin's other edits are saved");
    assert.equal(doc.signatureSection.signatures[0], SIG_IMG);
  });

  test("an admin's save that sends no signatures can still change a signed shift", async () => {
    await call("PUT", URL_, { as: "sue", body: { shiftSummary: { shift1: "fixed", shift2: "", shift3: "" } } });
    assert.equal(stored().shiftSummary.shift1, "fixed");
  });

  test("once a shift is signed, direct care staff can't move the report to another child", async () => {
    await call("PUT", URL_, {
      as: "bob",
      body: fullSave({ child: { childId: "c2", name: "Kid Two" }, childMeta_name: "Kid Two" }),
    });
    assert.deepEqual(stored().child, { childId: "c1", name: "Kid One" });
    assert.notEqual(stored().childMeta_name, "Kid Two");
  });

  test("an admin can still correct the child", async () => {
    await call("PUT", URL_, {
      as: "sue",
      body: fullSave({ signatureSection: storedReport().signatureSection, child: { childId: "c2", name: "Kid Two" }, childMeta_name: "Kid Two" }),
    });
    assert.equal(stored().child.childId, "c2");
    assert.equal(stored().childMeta_name, "Kid Two");
  });

  test("before any shift is signed, the child can still be changed", async () => {
    reports.docs = [storedReport({ signatureSection: staleSignatures })];
    await call("PUT", URL_, { as: "bob", body: fullSave({ child: { childId: "c2", name: "Kid Two" } }) });
    assert.equal(stored().child.childId, "c2");
  });

  test("a dotted key nested deeper than the check looks is rejected, not let through", async () => {
    let deep = { "a.b": 1 };
    for (let i = 0; i < 25; i += 1) deep = { x: deep };
    const res = await call("PUT", URL_, { as: "bob", body: { clothingDescription: deep } });
    assert.equal(res.status, 400);
  });

  test("a left-out timeline row whose locked value is empty is restored in place", () => {
    const existing = storedReport({
      timeline: [
        { timeLabel: "7:00AM", shift1: "AA" },
        { timeLabel: "7:15AM", shift1: "" },
        { timeLabel: "7:30AM", shift1: "AA" },
      ],
    });
    const updates = { timeline: [{ timeLabel: "7:00AM" }, { timeLabel: "7:30AM" }] };
    applySignedShiftLock(updates, existing, false);
    assert.deepEqual(updates.timeline.map((e) => [e.timeLabel, e.shift1]), [["7:00AM", "AA"], ["7:15AM", ""], ["7:30AM", "AA"]]);
  });
});
