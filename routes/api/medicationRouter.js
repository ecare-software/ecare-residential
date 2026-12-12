const express = require("express");
const crypto = require("crypto");
const MedicationLog = require("../../models/Medication");
const { MEDICATION_ERROR_TYPES } = require("../../models/Medication");
const IncidentReport = require("../../models/IncidentReport");
const Client = require("../../models/Client");
const {
  resolveHomeScopedUser,
  hasValidSignature,
  MISSING_SIGNATURE_ERROR,
} = require("../../utils/requireUserSignature");
const { isAdminUser } = require("../../utils/adminRoles");
const {
  containsMongoOperatorKey,
  MONGO_OPERATOR_ERROR,
} = require("../../utils/rejectMongoOperators");
const { applyCreateDateEdit } = require("../../utils/applyCreateDateEdit");
const {
  resolveHomeClient,
  unchangedSince,
  CONFLICT_ERROR,
} = require("../../utils/formIntegrity");

const router = express.Router();

// How the Medication Log is split between roles:
//
// - Setup (the child, month, allergies, prescriber/pharmacy and each
//   medication's name/strength/dosage/frequency/reasons) is entered by an
//   administrator: POST / and the setup fields of PUT /:id.
// - Staff record each dose with the dose endpoints (POST/PUT
//   /:homeId/:id/doses), which add to the log's cumulative record without
//   re-entering the setup. Each entry is stamped with who logged it and
//   when, and flagged `late` if that was more than 2 hours after the dose
//   was given.
// - The setup is carried into each new month automatically (POST
//   /:homeId/month/:childId), so staff can keep logging without waiting
//   for an administrator every month.
//
// Dose entries are never taken from a setup save (POST / or PUT /:id):
// those always keep the stored entries, so an administrator saving a stale
// copy of the form can't erase doses staff logged in the meantime.

// Mirrors the client's isCaregiverSignatureCaptured check (MedicationLog.js)
// - a signature counts as captured if it's a non-empty stroke-data array
// or a real data: URL, not just a non-empty string of any kind.
function isSignaturePresent(sig) {
  if (Array.isArray(sig)) return sig.length > 0;
  if (typeof sig === "string") return sig.startsWith("data:image/") && sig.length > 100;
  return false;
}

// The completion invariant: a Medication Log can only be COMPLETED once
// both caregiver slots (indices 0 and 1) have a captured signature. The
// client already blocks Submit on this (see MedicationLog.js), but that
// only protects the UI - a direct API request must not be able to bypass
// it, so it's enforced here too.
function hasRequiredCaregiverSignatures(caregivers) {
  if (!Array.isArray(caregivers) || caregivers.length < 2) return false;
  return isSignaturePresent(caregivers[0]?.signature) && isSignaturePresent(caregivers[1]?.signature);
}

const CLIENT_REQUIRED_ERROR = "Please select a client from this home.";
const NOT_ADMIN_SETUP_ERROR =
  "Only an administrator can set up a Medication Log or change its medication information.";
const MONTH_REQUIRED_ERROR = "Please choose the month (and year) for this Medication Log.";

// Older incident reports were saved without a clientId, only the child's
// name. A name-only report is attributed to a child only when that name is
// unambiguous - exactly one client in the home has it - so two children
// with the same name never see (or get linked to) each other's reports.
async function isUniqueChildName(homeId, name) {
  if (!name) return false;
  return (await Client.countDocuments({ homeId, childMeta_name: name })) === 1;
}

// The log's child, resolved within the caller's own home: the id and name
// come from the Client record, never the request. Returns null if there's
// no such client in this home.
async function resolveHomeChild(authUser, childId) {
  const client = await resolveHomeClient(authUser, childId);
  return client ? { childId: client.clientId, name: client.childMeta_name } : null;
}

const NOT_ADMIN_APPROVAL_ERROR = "Only an administrator can approve or unapprove a Medication Log.";
const NOT_COMPLETED_APPROVAL_ERROR =
  "This Medication Log is still in progress. It can only be approved after it has been submitted.";
const APPROVED_LOCKED_ERROR =
  "This Medication Log has been approved and can only be edited by an administrator.";

// Approval fields are always computed server-side from the verified admin
// (approvalFields below) - never taken from the request body.
const APPROVAL_KEYS = ["approved", "approvedBy", "approvedByName", "approvedByDate", "approvedSig"];

function approvalFields(approved, authUser) {
  return approved
    ? {
        approved: true,
        approvedBy: authUser.email,
        approvedByName: `${authUser.firstName} ${authUser.lastName}`,
        approvedByDate: new Date(),
        approvedSig: authUser.signature,
      }
    : { approved: false, approvedBy: "", approvedByName: "", approvedByDate: null, approvedSig: [] };
}

const flatten = (log) => ({
  ...log.toObject(),
  childName: log.child?.name || "",
  childId: log.child?.childId || "",
});

const MISSING_SIGNATURES_ERROR =
  "Both caregiver signatures are required before a Medication Log can be marked COMPLETED.";

// ---------------------------------------------------------------------------
// Months, frequencies and log tables
// ---------------------------------------------------------------------------

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const isValidMonth = (value) => typeof value === "string" && MONTH_RE.test(value);

function daysInMonth(monthYear) {
  const m = MONTH_RE.exec(monthYear || "");
  if (!m) return 31;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
}

// Dose slots per day for a frequency (mirrors getDoseCount in
// MedicationLog.js). PRN and Other have no fixed slots - each dose given is
// added to the day.
const DOSE_COUNTS = {
  Daily: 1,
  "Twice Daily": 2,
  "Three Times Daily": 3,
  "PRN (as Needed)": 0,
  Other: 0,
};
const doseCountFor = (frequency) =>
  Object.prototype.hasOwnProperty.call(DOSE_COUNTS, frequency) ? DOSE_COUNTS[frequency] : 1;

const emptyDose = () => ({ time: "", initials: "", amountRemaining: "" });

function emptyLogTable(frequency, monthYear) {
  const count = doseCountFor(frequency);
  return {
    days: Array.from({ length: daysInMonth(monthYear) }, (_, i) => ({
      day: i + 1,
      doses: Array.from({ length: count }, emptyDose),
    })),
  };
}

// Whether a dose slot holds a recorded dose (rather than an empty slot).
const doseHasEntry = (dose) =>
  !!(
    dose &&
    (dose.time ||
      dose.initials ||
      dose.amountRemaining ||
      dose.loggedAt ||
      dose.refused ||
      dose.errorType)
  );

const medHasEntries = (med) =>
  (med?.logTable?.days || []).some((day) => (day?.doses || []).some(doseHasEntry));

// Re-sizes each day's slots to the (possibly new) frequency without moving
// anything: every dose stays at its index (that's its "Time n" row in the
// grid), and only empty slots at the end are added or trimmed - so a
// setup save never drops a logged dose or shifts it to another slot.
function reshapeLogTable(logTable, frequency, monthYear) {
  const count = doseCountFor(frequency);
  const byDay = new Map(
    (logTable?.days || []).map((day) => [Number(day.day), [...(day.doses || [])]])
  );
  const lastDay = Math.max(daysInMonth(monthYear), ...[...byDay.keys()].filter(Number.isFinite));
  const days = [];
  for (let d = 1; d <= lastDay; d++) {
    let doses = byDay.get(d) || [];
    if (count === 0) {
      // PRN/Other have no scheduled slots - empty ones would only show as
      // blank rows (entries are identified by contents, not position).
      doses = doses.filter(doseHasEntry);
    }
    while (doses.length > count && !doseHasEntry(doses[doses.length - 1])) doses.pop();
    while (doses.length < count) doses.push(emptyDose());
    days.push({ day: d, doses });
  }
  return { days };
}

// A medication's setup fields from a request - never its dose entries.
function medicationSetup(m) {
  const str = (v) => (v == null ? "" : String(v));
  return {
    name: str(m?.name).trim(),
    dosage: str(m?.dosage),
    strength: str(m?.strength),
    frequency: str(m?.frequency),
    otherFrequency: str(m?.otherFrequency),
    reasonPrescribed: str(m?.reasonPrescribed),
    prnReasonDetails: str(m?.prnReasonDetails),
    discontinued: m?.discontinued === true,
  };
}

const medKey = (m) => String(m?.medicationId || m?.id || "");

// A medication's id, derived from what's stored (its own subdocument _id for
// an older medication saved without one) so it's the same every time it's
// computed - never a fresh random id.
const stableMedId = (m) =>
  String(m?.medicationId || m?.id || (m?._id ? m._id : crypto.randomUUID()));

// Builds the medications to store from a setup save: setup fields from the
// request, dose entries from what's stored. Returns { medications, error }.
function mergeMedicationSetup(requestMeds, existingMeds, monthYear) {
  if (!Array.isArray(requestMeds)) {
    return { error: "medications must be a list." };
  }
  const existingByKey = new Map();
  (existingMeds || []).forEach((m) => {
    if (m.medicationId) existingByKey.set(String(m.medicationId), m);
    if (m.id) existingByKey.set(String(m.id), m);
  });

  const used = new Set();
  const medications = [];
  for (const reqMed of requestMeds) {
    const setup = medicationSetup(reqMed);
    if (!setup.name) {
      return { error: "Every medication needs a name." };
    }
    const match =
      existingByKey.get(String(reqMed?.medicationId || "")) ||
      existingByKey.get(String(reqMed?.id || ""));
    if (match && !used.has(match)) {
      used.add(match);
      medications.push({
        ...(match._id ? { _id: match._id } : {}),
        medicationId: stableMedId(match),
        id: match.id || match.medicationId,
        ...setup,
        logTable: reshapeLogTable(match.logTable, setup.frequency, monthYear),
      });
    } else {
      const medicationId = crypto.randomUUID();
      medications.push({
        medicationId,
        id: reqMed?.id ? String(reqMed.id) : medicationId,
        ...setup,
        logTable: emptyLogTable(setup.frequency, monthYear),
      });
    }
  }

  // A medication left out of the request is being removed - only allowed
  // while nothing has been logged for it.
  for (const m of existingMeds || []) {
    if (!used.has(m) && medHasEntries(m)) {
      return {
        error: `${m.name || "A medication"} already has doses logged on this Medication Log, so it can't be removed. Mark it as discontinued instead.`,
      };
    }
  }
  return { medications, error: null };
}

const plain = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------------------
// Medication errors linked to incident reports
// ---------------------------------------------------------------------------

// Checks that every id in `ids` is one of this home's incident reports
// about `child` (by clientId, or by name for an older report saved without
// one - only when the name is unique in the home). Returns an error or null.
async function incidentLinkError(ids, authUser, child) {
  if (!ids.length) return null;
  let reports;
  try {
    reports = await IncidentReport.find({
      _id: { $in: ids },
      homeId: authUser.homeId,
    }).select("clientId childMeta_name");
  } catch (e) {
    reports = []; // malformed id
  }
  const nameIsUnique = await isUniqueChildName(authUser.homeId, child?.name);
  const sameChild = (report) =>
    (child?.childId && report.clientId === child.childId) ||
    (!report.clientId && nameIsUnique && report.childMeta_name === child.name);
  const valid = new Set(reports.filter(sameChild).map((r) => String(r._id)));
  if (ids.some((id) => !valid.has(id))) {
    return "A linked incident report must be one of this home's incident reports for this child.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Dose entries
// ---------------------------------------------------------------------------

const LATE_AFTER_MS = 2 * 60 * 60 * 1000; // must be recorded within 2 hours
const CORRECTION_WINDOW_MS = 2 * 60 * 60 * 1000; // staff may fix their own entry for 2 hours
const FUTURE_SLACK_MS = 5 * 60 * 1000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const initialsOf = (user) =>
  `${(user?.firstName || "").trim().charAt(0)}${(user?.lastName || "").trim().charAt(0)}`.toUpperCase();
const fullNameOf = (user) => `${user?.firstName || ""} ${user?.lastName || ""}`.trim();

// Validates the dose fields a person enters (time, amount remaining,
// refused, medication error) and computes when the dose was given.
// Returns { fields, error }.
function parseDoseFields(body, monthYear, dayNumber) {
  const timeMatch = TIME_RE.exec(typeof body?.time === "string" ? body.time : "");
  if (!timeMatch) {
    return { error: "Please enter the time the dose was given." };
  }
  const tz = Number(body?.tzOffsetMinutes);
  if (!Number.isInteger(tz) || tz < -840 || tz > 840) {
    return { error: "Invalid timezone." };
  }
  const amountRemaining = body?.amountRemaining == null ? "" : String(body.amountRemaining).trim();
  if (amountRemaining.length > 50) {
    return { error: "Amount remaining is too long." };
  }
  const refused = body?.refused === true;
  if (!refused && !amountRemaining) {
    return { error: "Please enter the amount remaining." };
  }

  const fields = { time: body.time, amountRemaining, refused, tzOffsetMinutes: tz };
  if (body?.errorType) {
    if (!MEDICATION_ERROR_TYPES.includes(body.errorType)) {
      return { error: "Invalid medication error type." };
    }
    fields.errorType = body.errorType;
  }
  if (body?.linkedIncidentReportId) {
    if (!fields.errorType) {
      return {
        error: "An incident report can only be linked to a dose that has a medication error.",
      };
    }
    fields.linkedIncidentReportId = String(body.linkedIncidentReportId);
  }

  const [, year, month] = MONTH_RE.exec(monthYear);
  // Wall-clock time in the logger's timezone -> an absolute instant.
  fields.administeredAt = new Date(
    Date.UTC(Number(year), Number(month) - 1, dayNumber, Number(timeMatch[1]), Number(timeMatch[2])) +
      tz * 60 * 1000
  );
  if (fields.administeredAt.getTime() > Date.now() + FUTURE_SLACK_MS) {
    return { error: "A dose can't be logged for a time that hasn't happened yet." };
  }
  return { fields, error: null };
}

// Whether `dose` is the entry the user was looking at. The client sends what
// it showed (`expected`): who logged it and when, or - for older entries
// typed into the grid, which have no logger - their time/initials/amount.
// Positions alone aren't enough: another correction or removal may have
// shifted the day's entries since the user loaded the log.
function isExpectedDose(dose, expected) {
  if (!expected || typeof expected !== "object" || !doseHasEntry(dose)) return false;
  if (expected.loggedAt) {
    const a = new Date(dose.loggedAt || 0).getTime();
    const b = new Date(expected.loggedAt).getTime();
    return !Number.isNaN(b) && a === b && (dose.loggedBy || "") === String(expected.loggedBy || "");
  }
  return (
    !dose.loggedAt &&
    (dose.time || "") === String(expected.time || "") &&
    (dose.initials || "") === String(expected.initials || "") &&
    (dose.amountRemaining || "") === String(expected.amountRemaining || "")
  );
}

const ENTRY_CHANGED_ERROR =
  "That dose entry was changed or removed by someone else. Reload the log to see the latest version.";

// The latest month a log may be started for. The server's clock may be
// ahead of or behind the home's, so this allows for timezones.
function latestStartableMonth() {
  const d = new Date(Date.now() + 14 * 60 * 60 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function findMedication(medications, medicationId) {
  const key = String(medicationId || "");
  if (!key) return -1;
  return medications.findIndex((m) => String(m.medicationId || "") === key || String(m.id || "") === key);
}

// Reads the log, lets `compute(existing)` work out the change, and writes it
// only if nobody else changed the log in between - otherwise re-reads and
// tries again (each change is computed from the fresh copy, so retrying is
// safe). Returns { log } or { status, error }.
async function updateWithRetry(id, authUser, compute) {
  for (let attempt = 0; attempt < 4; attempt++) {
    let existing = null;
    try {
      existing = await MedicationLog.findOne({ _id: id, homeId: authUser.homeId });
    } catch (e) {
      existing = null; // malformed id
    }
    if (!existing) return { status: 404, error: "Medication log not found" };

    const result = await compute(existing);
    if (result.error) return result;

    const updated = await MedicationLog.findOneAndUpdate(
      { _id: id, homeId: authUser.homeId, ...unchangedSince(existing) },
      { $set: { ...result.updates, lastEditDate: new Date() } },
      { new: true, runValidators: true }
    );
    if (updated) return { log: updated };
    const stillExists = await MedicationLog.exists({ _id: id, homeId: authUser.homeId });
    if (!stillExists) return { status: 404, error: "Medication log not found" };
  }
  return { status: 409, error: CONFLICT_ERROR };
}

const sendResult = (res, result) =>
  result.error
    ? res.status(result.status || 400).json({ error: result.error })
    : res.json(flatten(result.log));

function migrateOldLogTable(med) {
  if (med?.logTable?.entries && !med.logTable.days) {
    const map = {};

    for (const entry of med.logTable.entries) {
      if (!map[entry.day]) {
        map[entry.day] = {
          day: entry.day,
          doses: []
        };
      }

      map[entry.day].doses.push({
        time: entry.time || "",
        initials: entry.initials || "",
        amountRemaining: entry.amountRemaining || ""
      });
    }

    med.logTable = { days: Object.values(map) };
    delete med.logTable.entries;
  }
}

const caregiversFrom = (list) =>
  Array.isArray(list)
    ? list.map((c) => ({
        name: c?.name || "",
        signature: c?.signature || "",
        date: c?.date || new Date(),
        initials: c?.initials || "",
        title: c?.title || "",
      }))
    : [];

const SETUP_FIELDS = [
  "unit",
  "allergiesOrContraindications",
  "childRefusal",
  "prescriberName",
  "prescriberPhone",
  "pharmacyName",
  "pharmacyPhone",
];

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

// Set up a new Medication Log (administrators only).
router.post("/", async (req, res) => {
  try {
    const body = req.body;

    // Same verified-authentication + home-match requirement as the other
    // form POSTs (see utils/requireUserSignature.js).
    const { authUser, errorResponse } = await resolveHomeScopedUser(req, body.homeId);
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }
    if (!isAdminUser(authUser)) {
      return res.status(403).json({ error: NOT_ADMIN_SETUP_ERROR });
    }

    // Must be a real client of this home - not whatever id/name the
    // request claims.
    const postChild = await resolveHomeChild(authUser, body.child?.childId || body.childId);
    if (!postChild) {
      return res.status(400).json({ error: CLIENT_REQUIRED_ERROR });
    }
    if (!isValidMonth(body.monthYear)) {
      return res.status(400).json({ error: MONTH_REQUIRED_ERROR });
    }
    // One log per child per month keeps the month's doses together.
    const duplicate = await MedicationLog.findOne({
      homeId: authUser.homeId,
      "child.childId": postChild.childId,
      monthYear: body.monthYear,
    }).select("_id");
    if (duplicate) {
      return res.status(409).json({
        error: `${postChild.name} already has a Medication Log for this month. Open that log to update it.`,
        existingId: String(duplicate._id),
      });
    }

    const { medications, error: medError } = mergeMedicationSetup(
      Array.isArray(body.medications) ? body.medications : [],
      [],
      body.monthYear
    );
    if (medError) {
      return res.status(400).json({ error: medError });
    }

    const setup = {};
    SETUP_FIELDS.forEach((key) => {
      setup[key] = body[key] == null ? "" : String(body[key]);
    });

    const newLog = new MedicationLog({
      createDate: body.createDate || new Date(),
      // Sourced from the authenticated user, not the request body.
      homeId: authUser.homeId,
      child: postChild,
      childMeta_name: postChild.name,
      monthYear: body.monthYear,
      ...setup,
      medications,
      caregivers: caregiversFrom(body.caregivers),
      formType: "Medication Log",
      createdBy: authUser.email,
      createdByName: fullNameOf(authUser),
      // A new log is never pre-approved - approval is an admin action on
      // an existing log (PUT below).
      approved: false,
      status: body.status || "IN_PROGRESS",
      lastEditDate: new Date(),
    });

    if (newLog.status === "COMPLETED" && !hasRequiredCaregiverSignatures(newLog.caregivers)) {
      return res.status(400).json({ error: MISSING_SIGNATURES_ERROR });
    }

    const saved = await newLog.save();
    return res.json(flatten(saved));
  } catch (err) {
    console.error("Error creating medication log:", err);
    res.status(500).json({ error: "Failed to create Medication Log" });
  }
});

// The child's Medication Log for a month - what staff open to log doses.
// If there isn't one yet but the child has an earlier month's log, responds
// with a preview of this month's log built from that log's setup (dose grid
// empty, no _id) - nothing is saved just for looking. It's saved when the
// first thing is recorded on it: the client re-sends with { start: true }
// (see ensureSavedLog in MedicationLog.js), which only works once the month
// has begun. If the child has never had a log, responds { needsSetup: true }:
// an administrator has to set it up first.
router.post("/:homeId/month/:childId", async (req, res) => {
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }
  try {
    const monthYear = req.body?.monthYear;
    if (!isValidMonth(monthYear)) {
      return res.status(400).json({ error: MONTH_REQUIRED_ERROR });
    }
    const child = await resolveHomeChild(authUser, req.params.childId);
    if (!child) {
      return res.status(400).json({ error: CLIENT_REQUIRED_ERROR });
    }
    const forMonth = {
      homeId: authUser.homeId,
      "child.childId": child.childId,
      monthYear,
    };
    // Before this change a child could end up with several logs in a month;
    // the one edited most recently is the one to keep using.
    const existing = await MedicationLog.find(forMonth).sort({ lastEditDate: -1 });
    if (existing.length) {
      return res.json({ log: flatten(existing[0]), otherLogsThisMonth: existing.length - 1 });
    }

    const previous = await MedicationLog.findOne({
      homeId: authUser.homeId,
      "child.childId": child.childId,
      monthYear: { $lt: monthYear, $regex: /^\d{4}-(0[1-9]|1[0-2])$/ },
    }).sort({ monthYear: -1, lastEditDate: -1 });
    if (!previous) {
      return res.json({ needsSetup: true });
    }

    const carried = new MedicationLog({
      createDate: new Date(),
      homeId: authUser.homeId,
      child,
      childMeta_name: child.name,
      monthYear,
      ...Object.fromEntries(SETUP_FIELDS.filter((k) => k !== "childRefusal").map((k) => [k, previous[k] || ""])),
      medications: (previous.medications || [])
        .filter((m) => !m.discontinued)
        .map((m) => ({
          // Same id in the preview and in the log saved from it - the
          // preview's ids are what the first dose is logged against.
          medicationId: stableMedId(m),
          id: m.id || m.medicationId,
          ...medicationSetup(m),
          logTable: emptyLogTable(m.frequency, monthYear),
        })),
      carriedForwardFrom: String(previous._id),
      caregivers: [],
      formType: "Medication Log",
      createdBy: authUser.email,
      createdByName: fullNameOf(authUser),
      approved: false,
      status: "IN_PROGRESS",
      lastEditDate: new Date(),
    });
    if (req.body?.start !== true) {
      const preview = flatten(carried);
      delete preview._id;
      return res.json({ log: preview, otherLogsThisMonth: 0, carriedForward: true, preview: true });
    }
    // Administrators may set up a month in advance; staff only start the
    // current one (doses can't be logged ahead of time anyway).
    if (monthYear > latestStartableMonth() && !isAdminUser(authUser)) {
      return res.status(400).json({
        error: "This month hasn't started yet, so its Medication Log can't be started.",
      });
    }
    await carried.save();

    // Two people starting the month at the same moment could each save
    // one - keep the first one created and drop the other (it's empty).
    const all = await MedicationLog.find(forMonth).sort({ createDate: 1, _id: 1 });
    if (all.length > 1 && String(all[0]._id) !== String(carried._id)) {
      await MedicationLog.deleteOne({ _id: carried._id });
      return res.json({ log: flatten(all[0]), otherLogsThisMonth: 0, startedNow: false });
    }
    return res.json({ log: flatten(carried), otherLogsThisMonth: 0, carriedForward: true, startedNow: true });
  } catch (err) {
    console.error("Error opening monthly medication log:", err);
    res.status(500).json({ error: "Failed to open the Medication Log" });
  }
});

// Log a dose (any staff member of the home). The dose goes in the day's
// next empty slot for a scheduled medication, or is added to the day for a
// PRN/Other medication. Who logged it, when, and whether that was more than
// 2 hours after it was given are recorded server-side.
router.post("/:homeId/:id/doses", async (req, res) => {
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }
  if (containsMongoOperatorKey(req.body)) {
    return res.status(400).json({ error: MONGO_OPERATOR_ERROR });
  }
  try {
    const isAdmin = isAdminUser(authUser);
    const result = await updateWithRetry(req.params.id, authUser, async (existing) => {
      if (existing.approved && !isAdmin) {
        return { status: 403, error: APPROVED_LOCKED_ERROR };
      }
      if (!isValidMonth(existing.monthYear)) {
        return {
          error: "This Medication Log has no month set. An administrator needs to set the month before doses can be logged.",
        };
      }
      const medications = plain(existing.medications);
      const medIndex = findMedication(medications, req.body?.medicationId);
      if (medIndex === -1) {
        return { error: "Please choose a medication on this log." };
      }
      const med = medications[medIndex];
      if (med.discontinued) {
        return { error: `${med.name} has been discontinued, so doses can't be logged for it.` };
      }
      const dayNumber = Number(req.body?.day);
      if (!Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > daysInMonth(existing.monthYear)) {
        return { error: "Please choose a day within this log's month." };
      }
      const { fields, error } = parseDoseFields(req.body, existing.monthYear, dayNumber);
      if (error) return { error };
      if (fields.linkedIncidentReportId) {
        const linkError = await incidentLinkError([fields.linkedIncidentReportId], authUser, existing.child);
        if (linkError) return { error: linkError };
      }

      const now = new Date();
      const dose = {
        ...fields,
        initials: initialsOf(authUser),
        loggedBy: authUser.email,
        loggedByName: fullNameOf(authUser),
        loggedAt: now,
        late: now.getTime() - fields.administeredAt.getTime() > LATE_AFTER_MS,
      };

      med.logTable = med.logTable || { days: [] };
      med.logTable.days = med.logTable.days || [];
      let day = med.logTable.days.find((d) => Number(d.day) === dayNumber);
      if (!day) {
        day = { day: dayNumber, doses: [] };
        med.logTable.days.push(day);
        med.logTable.days.sort((a, b) => a.day - b.day);
      }
      day.doses = day.doses || [];
      const slots = doseCountFor(med.frequency);
      // Older logs can be missing days or slots (e.g. a grid saved before
      // the month was set) - give the day its scheduled slots first.
      while (day.doses.length < slots) day.doses.push(emptyDose());
      if (slots > 0) {
        // Count what's logged (a dose can sit in any slot, e.g. after a
        // frequency change) and only fill slots within the schedule.
        const logged = day.doses.filter(doseHasEntry).length;
        const open = logged >= slots ? -1 : day.doses.slice(0, slots).findIndex((d) => !doseHasEntry(d));
        if (open === -1) {
          return {
            error: `All ${slots} scheduled dose${slots === 1 ? "" : "s"} of ${med.name} for day ${dayNumber} ${slots === 1 ? "has" : "have"} already been logged. If one of them is wrong, correct that entry instead.`,
          };
        }
        day.doses[open] = dose;
      } else {
        day.doses.push(dose);
      }
      return { updates: { medications } };
    });
    sendResult(res, result);
  } catch (err) {
    console.error("Error logging dose:", err);
    res.status(500).json({ error: "Failed to log the dose" });
  }
});

// Correct or remove one logged dose. Staff can change only an entry they
// logged themselves, within 2 hours of logging it; administrators can
// change any entry.
router.put("/:homeId/:id/doses", async (req, res) => {
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }
  if (containsMongoOperatorKey(req.body)) {
    return res.status(400).json({ error: MONGO_OPERATOR_ERROR });
  }
  try {
    const isAdmin = isAdminUser(authUser);
    const result = await updateWithRetry(req.params.id, authUser, async (existing) => {
      if (existing.approved && !isAdmin) {
        return { status: 403, error: APPROVED_LOCKED_ERROR };
      }
      const medications = plain(existing.medications);
      const medIndex = findMedication(medications, req.body?.medicationId);
      const med = medIndex === -1 ? null : medications[medIndex];
      const dayNumber = Number(req.body?.day);
      const day = med?.logTable?.days?.find((d) => Number(d.day) === dayNumber);
      // `doseIndex` is where the entry was when the user loaded the log;
      // `expected` says which entry it is. Use the position only if it
      // still holds that entry, otherwise find the entry on that day.
      const expected = req.body?.expected;
      if (!expected || typeof expected !== "object") {
        return { error: "Please reload the log and try again." };
      }
      const hint = Number(req.body?.doseIndex);
      let doseIndex = Number.isInteger(hint) && isExpectedDose(day?.doses?.[hint], expected) ? hint : -1;
      if (doseIndex === -1 && day) {
        doseIndex = (day.doses || []).findIndex((d) => isExpectedDose(d, expected));
      }
      if (doseIndex === -1) {
        return { status: 409, error: ENTRY_CHANGED_ERROR };
      }
      const dose = day.doses[doseIndex];

      if (!isAdmin) {
        const ownEntry = dose.loggedBy && dose.loggedBy === authUser.email;
        const withinWindow =
          dose.loggedAt && Date.now() - new Date(dose.loggedAt).getTime() <= CORRECTION_WINDOW_MS;
        if (!ownEntry || !withinWindow) {
          return {
            status: 403,
            error: ownEntry
              ? "Entries can only be changed for 2 hours after they're logged. Ask an administrator to correct it."
              : "You can only change dose entries you logged. Ask an administrator to correct it.",
          };
        }
      }

      if (req.body?.action === "remove") {
        if (doseCountFor(med.frequency) > 0) {
          day.doses[doseIndex] = emptyDose(); // keep the scheduled slot
        } else {
          day.doses.splice(doseIndex, 1);
        }
        return { updates: { medications } };
      }

      if (!isValidMonth(existing.monthYear)) {
        return { error: "This Medication Log has no month set, so its entries can't be corrected here." };
      }
      const { fields, error } = parseDoseFields(req.body, existing.monthYear, dayNumber);
      if (error) return { error };
      if (fields.linkedIncidentReportId && fields.linkedIncidentReportId !== dose.linkedIncidentReportId) {
        const linkError = await incidentLinkError([fields.linkedIncidentReportId], authUser, existing.child);
        if (linkError) return { error: linkError };
      }

      const corrected = {
        ...dose,
        ...fields,
        correctedBy: authUser.email,
        correctedByName: fullNameOf(authUser),
        correctedAt: new Date(),
      };
      if (!fields.errorType) delete corrected.errorType;
      if (!fields.linkedIncidentReportId) delete corrected.linkedIncidentReportId;
      // Lateness is about when it was first recorded, not when it was corrected.
      if (corrected.loggedAt) {
        corrected.late =
          new Date(corrected.loggedAt).getTime() - fields.administeredAt.getTime() > LATE_AFTER_MS;
      }
      day.doses[doseIndex] = corrected;
      return { updates: { medications } };
    });
    sendResult(res, result);
  } catch (err) {
    console.error("Error correcting dose:", err);
    res.status(500).json({ error: "Failed to update the dose" });
  }
});

// Incident reports a dose's medication error can be linked to: this
// home's reports about the given child (matched by clientId, or - for older
// reports saved without one - by name, only when no other client in the
// home shares it; see isUniqueChildName). Returns just enough to pick one.
router.get("/:homeId/incidentReports/:childId", async (req, res) => {
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }
  try {
    let client = null;
    try {
      client = await Client.findOne({ _id: req.params.childId, homeId: authUser.homeId })
        .select("childMeta_name");
    } catch (e) {
      client = null; // malformed id
    }
    if (!client) return res.json([]);
    const matchers = [{ clientId: String(client._id) }];
    if (await isUniqueChildName(authUser.homeId, client.childMeta_name)) {
      matchers.push({ clientId: { $in: [null, ""] }, childMeta_name: client.childMeta_name });
    }
    const reports = await IncidentReport.find({
      homeId: authUser.homeId,
      $or: matchers,
    })
      .select("dateOfIncident time_of_incident nature_of_incident createDate")
      .sort({ createDate: -1 });
    res.json(reports);
  } catch (err) {
    res.status(500).json({ error: "Error loading incident reports" });
  }
});

// Login required and scoped to the caller's own home - the URL's homeId is
// only checked against it, never trusted (same as the other form routes).
router.get("/:homeId", async (req, res) => {
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }
  try {
    const medicationLogs = await MedicationLog.find({ homeId: authUser.homeId })
      .sort({ createDate: -1 });
    res.json(medicationLogs.map(flatten));
  } catch (err) {
    res.status(500).json({ error: "Error loading Medication Logs" });
  }
});

router.get(
  "/:homeId/:searchString/:submittedAfter/:submittedBefore/:submittedByA/:approved",
  async (req, res) => {
    const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }
    try {
      const { searchString, submittedAfter, submittedBefore, submittedByA, approved } =
        req.params;

      const query = { homeId: authUser.homeId };

      if (searchString && searchString !== "none") {
        // Escaped - this is a name search, not a caller-supplied regex.
        const escaped = searchString.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        query.childMeta_name = { $regex: escaped, $options: "i" };
      }
      if (submittedAfter && submittedAfter !== "none") {
        const after = new Date(submittedAfter);
        if (!Number.isNaN(after.getTime())) {
          query.createDate = { ...query.createDate, $gte: after };
        }
      }
      if (submittedBefore && submittedBefore !== "none") {
        const before = new Date(submittedBefore);
        if (!Number.isNaN(before.getTime())) {
          query.createDate = { ...query.createDate, $lte: before };
        }
      }
      // SearchContainer's "submitted by" options carry user emails.
      if (submittedByA && submittedByA !== "none") {
        query.createdBy = { $in: submittedByA.split(",") };
      }
      if (approved && approved !== "null") {
        query.approved = approved === "true";
      }

      const medicationLogs = await MedicationLog.find(query).sort({ createDate: -1 });

      for (const log of medicationLogs) {
        let changed = false;

        log.medications.forEach((med) => {
          if (med.logTable?.entries && !med.logTable.days) {
            migrateOldLogTable(med);
            changed = true;
          }
        });

        if (changed) await log.save();
      }

      res.json(medicationLogs.map(flatten));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error fetching Medication Log" });
    }
  }
);

// Saves the form itself: an administrator's setup changes, caregiver
// signatures, Finish Later / Submit, and approval. Served at both PUT /:id
// (the form's own saves, homeId in the body) and PUT /:homeId/:id (the
// report view's approve/unapprove, which puts homeId in the URL and sends
// only approval fields). Dose entries are never changed here - see the
// dose endpoints above.
const updateMedicationLog = async (req, res) => {
  try {
    const { id } = req.params;

    // Same verified-authentication + home-match requirement as the POST
    // handler above (see utils/requireUserSignature.js).
    const { authUser, errorResponse } = await resolveHomeScopedUser(
      req,
      req.params.homeId || req.body?.homeId
    );
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }

    // A $-prefixed key is a MongoDB update operator, not a field name - see
    // utils/rejectMongoOperators.js.
    if (containsMongoOperatorKey(req.body)) {
      return res.status(400).json({ error: MONGO_OPERATOR_ERROR });
    }
    const isAdmin = isAdminUser(authUser);

    const result = await updateWithRetry(id, authUser, async (existing) => {
      const body = req.body || {};
      const updates = {};

      // Staff can sign and submit, but the setup is the administrator's.
      // A staff save's setup fields are ignored rather than rejected: the
      // form doesn't offer them to staff, so they only arrive unchanged.
      if (isAdmin) {
        const monthAfter = body.monthYear !== undefined ? body.monthYear : existing.monthYear;
        const anyDoses = (existing.medications || []).some(medHasEntries);

        if (body.monthYear !== undefined && body.monthYear !== existing.monthYear) {
          if (!isValidMonth(body.monthYear)) {
            return { error: MONTH_REQUIRED_ERROR };
          }
          // An older log saved without a month can have one set even with
          // entries on it; once set, the month is fixed once doses exist.
          if (anyDoses && isValidMonth(existing.monthYear)) {
            return {
              error: "This Medication Log already has doses logged, so its month can't be changed.",
            };
          }
          const lastEntryDay = Math.max(
            0,
            ...(existing.medications || []).flatMap((m) =>
              (m.logTable?.days || []).filter((d) => (d.doses || []).some(doseHasEntry)).map((d) => Number(d.day) || 0)
            )
          );
          if (lastEntryDay > daysInMonth(body.monthYear)) {
            return {
              error: `This log has entries on day ${lastEntryDay}, which isn't in the month you chose.`,
            };
          }
          updates.monthYear = body.monthYear;
        }

        // The child is only ever the canonical Client record of this home.
        // An empty or unchanged id keeps the stored child (that client may
        // have been discharged since).
        const requestedChildId = body.child?.childId || "";
        if (requestedChildId && requestedChildId !== (existing.child?.childId || "")) {
          if (anyDoses) {
            return {
              error: "This Medication Log already has doses logged, so its child can't be changed.",
            };
          }
          const child = await resolveHomeChild(authUser, requestedChildId);
          if (!child) {
            return { error: CLIENT_REQUIRED_ERROR };
          }
          updates.child = child;
          updates.childMeta_name = child.name;
        }

        // Same one-log-per-child-per-month rule as POST /.
        if ((updates.monthYear || updates.child) && isValidMonth(monthAfter)) {
          const childAfter = updates.child || existing.child;
          const duplicate = await MedicationLog.findOne({
            _id: { $ne: existing._id },
            homeId: authUser.homeId,
            "child.childId": childAfter?.childId,
            monthYear: monthAfter,
          }).select("_id");
          if (duplicate) {
            return {
              status: 409,
              error: `${childAfter?.name || "This child"} already has a Medication Log for that month. Open that log instead.`,
            };
          }
        }

        SETUP_FIELDS.forEach((key) => {
          if (body[key] !== undefined) updates[key] = body[key] == null ? "" : String(body[key]);
        });

        if (body.medications !== undefined) {
          const { medications, error } = mergeMedicationSetup(
            body.medications,
            plain(existing.medications || []),
            monthAfter
          );
          if (error) return { error };
          updates.medications = medications;
        }

        if (body.createDate !== undefined) {
          updates.createDate = body.createDate;
          const createDateError = applyCreateDateEdit(updates, authUser, existing);
          if (createDateError) {
            return { error: createDateError };
          }
        }
      }

      if (body.caregivers !== undefined) {
        updates.caregivers = caregiversFrom(body.caregivers);
      }
      if (body.status !== undefined) {
        updates.status = body.status;
      }

      // Approval: only an admin can change it, and the approver fields come
      // from their verified login. A request that merely repeats the current
      // value (older clients send approved: false on every save) is ignored
      // rather than treated as an unapproval.
      const requestedApproval = body.approved;
      const isApprovalChange =
        requestedApproval !== undefined && (requestedApproval === true) !== existing.approved;
      const isEdit = Object.keys(updates).length > 0;

      if (existing.approved && !isAdmin && (isEdit || isApprovalChange)) {
        return { status: 403, error: APPROVED_LOCKED_ERROR };
      }
      const statusAfter = updates.status !== undefined ? updates.status : existing.status;
      // Only a COMPLETED log can be approved. Unapproving is always allowed.
      if (requestedApproval === true && statusAfter !== "COMPLETED") {
        return { error: NOT_COMPLETED_APPROVAL_ERROR };
      }
      if (isApprovalChange) {
        if (!isAdmin) {
          return { status: 403, error: NOT_ADMIN_APPROVAL_ERROR };
        }
        if (requestedApproval === true && !hasValidSignature(authUser)) {
          return { error: MISSING_SIGNATURE_ERROR };
        }
        Object.assign(updates, approvalFields(requestedApproval === true, authUser));
      } else if (existing.approved && statusAfter !== "COMPLETED") {
        // A Medication Log can move back from COMPLETED to IN_PROGRESS
        // (Finish Later). An approved log that does so - only an admin can
        // still edit it - is unapproved, so it's never left approved while
        // in progress.
        Object.assign(updates, approvalFields(false, authUser));
      }

      // The completion invariant runs against what will be stored.
      if (statusAfter === "COMPLETED") {
        const caregiversToCheck =
          updates.caregivers !== undefined ? updates.caregivers : existing.caregivers;
        if (!hasRequiredCaregiverSignatures(caregiversToCheck)) {
          return { error: MISSING_SIGNATURES_ERROR };
        }
      }
      return { updates };
    });
    sendResult(res, result);
  } catch (err) {
    console.error("Error updating medication log:", err);
    res.status(500).json({ error: "Failed to update Medication Log" });
  }
};

router.put("/:id", updateMedicationLog);
router.put("/:homeId/:id", updateMedicationLog);

// Admin-only and home-scoped, matching the report view, which only shows
// Delete to admins (ShowFormContainer's showDelete={isAdminRole}).
router.delete("/:homeId/:formId/", async (req, res) => {
  try {
    const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }
    if (!isAdminUser(authUser)) {
      return res.status(403).json({ error: "Only an administrator can delete a form." });
    }
    let data;
    try {
      data = await MedicationLog.deleteOne({ _id: req.params.formId, homeId: authUser.homeId });
    } catch (e) {
      data = { deletedCount: 0 }; // malformed id
    }
    if (!data.deletedCount) {
      return res.status(404).json({ error: "Medication log not found" });
    }
    res.json(data);
  } catch (err) {
    console.error("Error deleting medication log:", err);
    res.status(500).json({ error: "Failed to delete Medication Log" });
  }
});

module.exports = router;
