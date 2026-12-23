import {
  canViewForm,
  isIncidentReportReadOnly,
  SHARED_FORM_TYPES,
} from "./formVisibility";

const alice = { _id: "u-alice", email: "alice@home1.test", jobTitle: "Youth Care Worker" };
const bob = { _id: "u-bob", email: "bob@home1.test", jobTitle: "Youth Care Worker" };
const supervisor = { _id: "u-sue", email: "sue@home1.test", jobTitle: "Supervisor" };

const byAlice = (formType, extra = {}) => ({
  formType,
  createdBy: alice.email,
  ...extra,
});

describe("canViewForm (reports list)", () => {
  test("direct care staff can see Incident Reports written by others", () => {
    expect(canViewForm(byAlice("Incident Report"), bob)).toBe(true);
  });

  test("direct care staff can see Serious Incident Reports written by others", () => {
    expect(canViewForm(byAlice("Serious Incident Report"), bob)).toBe(true);
  });

  test("the forms that were already shared stay shared", () => {
    expect(canViewForm(byAlice("Daily Progress Note Two"), bob)).toBe(true);
    expect(canViewForm(byAlice("Medication Log"), bob)).toBe(true);
    expect(SHARED_FORM_TYPES).toEqual(
      expect.arrayContaining(["Daily Progress Note Two", "Medication Log"])
    );
  });

  test("other form types stay private to their author", () => {
    ["Restraint Report", "Health Body Check", "Illness Injury", "Admission Assessment"].forEach(
      (type) => {
        expect(canViewForm(byAlice(type), bob)).toBe(false);
        expect(canViewForm(byAlice(type), alice)).toBe(true);
      }
    );
  });

  test("a form is visible to whoever submitted it", () => {
    expect(canViewForm(byAlice("Restraint Report", { submittedBy: bob.email }), bob)).toBe(true);
  });

  test("Medication Destruction is visible to both witnesses", () => {
    const form = byAlice("Medication Destruction", { witness1Id: "u-x", witness2Id: bob._id });
    expect(canViewForm(form, bob)).toBe(true);
    expect(canViewForm({ ...form, witness2Id: "u-y" }, bob)).toBe(false);
  });

  test("admin-level roles can see every form", () => {
    expect(canViewForm(byAlice("Restraint Report"), supervisor)).toBe(true);
  });
});

describe("isIncidentReportReadOnly (report view)", () => {
  test("read-only for direct care staff who didn't write it", () => {
    expect(isIncidentReportReadOnly(byAlice("Incident Report"), bob)).toBe(true);
  });

  test("editable by its author", () => {
    expect(isIncidentReportReadOnly(byAlice("Incident Report"), alice)).toBe(false);
  });

  test("editable by admin-level roles", () => {
    expect(isIncidentReportReadOnly(byAlice("Incident Report"), supervisor)).toBe(false);
  });

  test("ownership uses createdById when the report has one", () => {
    const report = { createdById: "u-alice", createdBy: "alice.old@home1.test" };
    expect(isIncidentReportReadOnly(report, alice)).toBe(false);
    expect(isIncidentReportReadOnly(report, bob)).toBe(true);
    // An email match alone doesn't make you the owner once an id is recorded.
    expect(
      isIncidentReportReadOnly({ createdById: "u-alice", createdBy: bob.email }, bob)
    ).toBe(true);
  });

  test("falls back to email for older reports without createdById", () => {
    expect(isIncidentReportReadOnly({ createdById: "", createdBy: alice.email }, alice)).toBe(false);
    expect(isIncidentReportReadOnly({ createdBy: alice.email }, bob)).toBe(true);
  });

  test("read-only when the report or user is missing", () => {
    expect(isIncidentReportReadOnly(undefined, bob)).toBe(true);
    expect(isIncidentReportReadOnly(byAlice("Incident Report"), undefined)).toBe(true);
  });
});
