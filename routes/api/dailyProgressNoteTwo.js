const express = require("express");
const DailyReport = require("../../models/DailyProgressNoteTwo");
const {
  resolveAuthenticatedUser,
  resolveHomeScopedUser,
  NOT_AUTHENTICATED_ERROR,
} = require("../../utils/requireUserSignature");
const {
  containsMongoOperatorKey,
  containsDottedKey,
  MONGO_OPERATOR_ERROR,
} = require("../../utils/rejectMongoOperators");
const { applyCreateDateEdit } = require("../../utils/applyCreateDateEdit");
const { isAdminUser } = require("../../utils/adminRoles");
const { findOrNullOnBadId } = require("../../utils/findOrNullOnBadId");
const { applySignedShiftLock } = require("../../utils/dailyProgressShiftLock");

const router = express.Router();

function isValidSignatureImage(sig) {
  return typeof sig === "string" && sig.startsWith("data:image/") && sig.length > 100;
}

// selectedShifts was only added to the signatureSchema after this
// enforcement was written (see the model's schema comment) - records
// saved before that had signatures/initials/titles genuinely captured
// and persisted, but Mongoose silently stripped selectedShifts on every
// save since the field didn't exist yet. That data isn't recoverable
// (it was never written to the database, not just hidden), but index 0
// has always meant the AM/1st shift and index 1 the PM/2nd shift
// throughout this form's history - there's no other value either index
// could have meant - so a missing selectedShifts on an otherwise-valid
// legacy signature can be safely inferred positionally instead of
// rejecting a legitimately-completed old report outright.
const POSITIONAL_SHIFT_FALLBACK = ["AM", "PM", "NOC"];

// Resolves whether index idx has a valid AM/PM signature, and what shift
// it's for - either the value actually recorded, or the positional
// legacy fallback above when a real signature/initials/title exist but
// selectedShifts doesn't. `inferred: true` marks the fallback case so
// callers can self-heal it back into what gets persisted.
function resolveAmPmSignature(signatureSection, idx) {
  const signatures = signatureSection?.signatures;
  const initials = signatureSection?.initials;
  const titles = signatureSection?.titles;
  const selectedShifts = signatureSection?.selectedShifts;

  const hasCore =
    isValidSignatureImage(signatures?.[idx]) && !!initials?.[idx] && !!titles?.[idx];
  if (!hasCore) return { valid: false };

  // A truthy selectedShifts[idx] only counts if it actually names the
  // shift this slot represents - the client records AM/PM/NOC
  // (shift1/shift2/shift3) per slot, so a direct request could otherwise
  // put a NOC ("shift3") value in slot 0 or 1 (or any arbitrary string)
  // and still pass this check, even though slots 0/1 are specifically the
  // AM/PM signatures. A present-but-mismatched value is rejected outright
  // rather than falling back to the positional default below - it was
  // explicitly supplied and contradicts what this slot means, so it
  // shouldn't be silently reinterpreted as though it were missing.
  const expectedShift = POSITIONAL_SHIFT_FALLBACK[idx];
  const claimedShift = selectedShifts?.[idx];
  if (claimedShift) {
    return claimedShift === expectedShift
      ? { valid: true, shift: claimedShift, inferred: false }
      : { valid: false };
  }
  return { valid: true, shift: expectedShift, inferred: true };
}

// A report can only be completed once both the AM (shift 1) and PM
// (shift 2) shifts have a valid signature (real image, initials, title, and
// a shift matching its slot). Every report has those two shifts, whatever
// its shift count; the NOC shift (slot 2) doesn't block completion. The
// client also checks this, but that only protects the UI - this is the
// server-side backstop.
const REQUIRED_SIGNATURE_SLOTS = [0, 1];
function hasRequiredShiftSignatures(signatureSection) {
  return REQUIRED_SIGNATURE_SLOTS.every((idx) => resolveAmPmSignature(signatureSection, idx).valid);
}

// The rule before the AM+PM requirement: any one of the report's shifts
// signed. Still applied to a report that was already COMPLETED before this
// save - older reports were completed under it, and re-checking them against
// the new rule would block every later save, approvals included.
function hasAnyShiftSignature(signatureSection, shiftCount) {
  const slots = Number(shiftCount) === 2 ? [0, 1] : [0, 1, 2];
  return slots.some((idx) => resolveAmPmSignature(signatureSection, idx).valid);
}

// Backfills any inferred (legacy) selectedShifts into a signatureSection
// before it's persisted, so a record that gets re-saved converges to
// having the field explicitly populated and no longer needs the
// positional fallback on its next check. Returns the input unchanged if
// there's nothing to heal (including if it's missing/empty entirely -
// this never invents a signature that isn't there).
function healLegacySelectedShifts(signatureSection) {
  if (!signatureSection) return signatureSection;
  const selectedShifts = Array.isArray(signatureSection.selectedShifts)
    ? [...signatureSection.selectedShifts]
    : [];
  let healed = false;
  for (let idx = 0; idx < 3; idx++) {
    if (!selectedShifts[idx]) {
      const resolved = resolveAmPmSignature(signatureSection, idx);
      if (resolved.valid && resolved.inferred) {
        selectedShifts[idx] = resolved.shift;
        healed = true;
      }
    }
  }
  return healed ? { ...signatureSection, selectedShifts } : signatureSection;
}

const MISSING_SIGNATURES_ERROR =
  "The AM and PM shifts must both be signed (with initials, title, and shift) before this report can be marked COMPLETED.";
const LEGACY_MISSING_SIGNATURES_ERROR =
  "At least one shift signature (with initials, title, and shift) is required on a COMPLETED report.";

// router.use((req, res, next) => {
//   res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
//   res.set("Pragma", "no-cache");
//   res.set("Expires", "0");
//   res.set("Surrogate-Control", "no-store");
//   next();
// });


router.post("/", async (req, res) => {
  try {
    // Same verified-authentication + home-match requirement as the other
    // signature-protected form routes (see utils/requireUserSignature.js)
    // - without it, hasRequiredShiftSignatures below only checks the
    // *shape* of the submitted signatureSection, not who submitted it, so
    // any anonymous caller could supply a fabricated data URL plus
    // truthy initials/title/shift and pass the check outright.
    const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.body.homeId);
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }

    if (
      req.body.status === "COMPLETED" &&
      !hasRequiredShiftSignatures(req.body.signatureSection)
    ) {
      return res.status(400).json({ error: MISSING_SIGNATURES_ERROR });
    }

    const newReport = new DailyReport({
      createDate: req.body.createDate || new Date(),
      child: req.body.child || {},
      childMeta_name: req.body.childMeta_name || req.body.child?.name || "",
      // Sourced from the authenticated user, not the request body - a
      // record must belong to its creator's own home and be attributed to
      // them, never a home or identity the caller merely names.
      homeId: authUser.homeId,
      formType: req.body.formType || "Daily Progress Note Two",
      createdBy: authUser.email,
      createdByName: `${authUser.firstName} ${authUser.lastName}`,
      status: req.body.status || "IN_PROGRESS",
      // Always server-generated, never taken from the request - this
      // value is used for report ordering and shown as audit data, so a
      // caller-supplied lastEditDate could backdate/postdate a record or
      // skew its position in a sorted list.
      lastEditDate: new Date(),
      approved: req.body.approved || false,

      // Other sections
      staffInitials: req.body.staffInitials || {},
      levelOfPrecaution: req.body.levelOfPrecaution || {},
      hygieneCompleted: req.body.hygieneCompleted || {},
      dailyChoresCompleted: req.body.dailyChoresCompleted || {},
      medicationCompliance: req.body.medicationCompliance || {},
      dailyIntake: req.body.dailyIntake || {},
      staffIntervention: req.body.staffIntervention || {},
      residentBehaviorPerformance: req.body.residentBehaviorPerformance || {},
      recTherapeuticActivity: req.body.recTherapeuticActivity || {},
      timeline: req.body.timeline || [],
      shiftSummary: req.body.shiftSummary || {},
      clothingDescription: req.body.clothingDescription || {},
      shiftCount: Number(req.body.shiftCount) === 2 ? 2 : 3,
      // Only set if this brand-new record is being created already
      // COMPLETED - captures the shiftCount at that moment, permanently
      // (see the schema comment on completedShiftCount).
      completedShiftCount:
        req.body.status === "COMPLETED" ? (Number(req.body.shiftCount) === 2 ? 2 : 3) : undefined,
      signatureSection: req.body.signatureSection || {},
      shiftStatus: req.body.shiftStatus || {
        firstShift: { completed: false, userId: null },
        secondShift: { completed: false, userId: null },
        thirdShift: { completed: false, userId: null },
      },
    });

    const savedReport = await newReport.save();
    res.json(savedReport);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to create Daily Report" });
  }
});

router.get("/latest/:clientId", async (req, res) => {
  const clientId = req.params.clientId;
  const today = new Date();
  today.setHours(0, 0, 0, 0); // start of day

  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  try {
    const report = await DailyReport.findOne({
      "child.childId": clientId,
      createDate: { $gte: today, $lt: tomorrow }
    }).sort({ createDate: -1 });

    if (!report) return res.status(404).send("No report for today yet");
    res.json(report);
  } catch (err) {
    console.error(err);
    res.status(500).send("Server error");
  }
});

// GET THE CALLER'S OWN NOT-YET-COMPLETED REPORTS
// Backs the sign-in reminder for direct care staff (see App.js's
// checkIncompleteDailyProgressTwo). Identity and home come from the
// verified auth cookie, never the URL, so a caller can only ever list
// their own drafts. Only summary fields are returned - the reminder just
// needs enough to tell the reports apart, not the full form bodies.
// Limited to reports started within the last REMINDER_WINDOW_DAYS so old,
// abandoned drafts don't keep resurfacing on every sign-in.
const REMINDER_WINDOW_DAYS = 14;

router.get("/incomplete/mine", async (req, res) => {
  try {
    const authUser = await resolveAuthenticatedUser(req);
    if (!authUser) {
      return res.status(401).json({ error: NOT_AUTHENTICATED_ERROR });
    }

    const windowStart = new Date();
    windowStart.setDate(windowStart.getDate() - REMINDER_WINDOW_DAYS);

    const reports = await DailyReport.find({
      homeId: authUser.homeId,
      createdBy: authUser.email,
      status: { $ne: "COMPLETED" },
      createDate: { $gte: windowStart },
    })
      .select("childMeta_name createDate lastEditDate status")
      .sort({ createDate: -1 })
      .lean();

    res.json(reports);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch incomplete Daily Progress Note Two reports" });
  }
});

// GET ALL DAILY PROGRESS NOTE TWO BY HOME ID
router.get("/:homeId", (req, res) => {
  DailyReport.find({ homeId: req.params.homeId })
    // createDate as a secondary key: lastEditDate has a schema default for
    // new documents but was never backfilled onto older ones, so legacy
    // records missing it would otherwise all tie together and lose their
    // relative order.
    .sort({ lastEditDate: -1, createDate: -1 })
    .setOptions({ allowDiskUse: true })
    .exec()
    .then((dailyProgressNoteTwo) => res.json(dailyProgressNoteTwo))
    .catch((err) => res.status(404).json({ success: false, error: err.message }));
});

// GET DAILY PROGRESS NOTE TWO WITH FILTERS
router.get(
  "/:homeId/:searchString/:submittedAfter/:submittedBefore/:submittedByA/:approved",
  async (req, res) => {
    try {
      const {
        homeId,
        searchString,
        submittedAfter,
        submittedBefore,
        submittedByA,
        approved,
      } = req.params;

      let query = { homeId };

      // Client name filter
      if (searchString && searchString !== "none") {
        query.childMeta_name = { $regex: searchString, $options: "i" };
      }

      // Submitted date filter
      if (submittedAfter && submittedAfter !== "none") {
        query.createDate = { ...query.createDate, $gte: new Date(submittedAfter) };
      }
      if (submittedBefore && submittedBefore !== "none") {
        query.createDate = { ...query.createDate, $lte: new Date(submittedBefore) };
      }

      // Submitted by filter
      if (submittedByA && submittedByA !== "none") {
        query.createdByName = { $in: submittedByA.split(",") };
      }

      // Approved filter
      if (approved && approved !== "null") {
        query.approved = approved === "true";
      }

      console.log("DailyProgressNoteTwo query:", query);

      // Same secondary-sort fallback as the unfiltered list above.
      const data = await DailyReport.find(query).sort({ lastEditDate: -1, createDate: -1 });
      console.log("Fetched DailyProgressNoteTwo data:", data.length, "records");

      res.json(data);
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Error fetching Daily Progress Note Two" });
    }
  }
);





// GET REPORT BY ID
router.get("/report/:reportId", async (req, res) => {
  try {
    const report = await DailyReport.findById(req.params.reportId).exec();
    if (!report) return res.status(404).json({ success: false, message: "Report not found" });
    res.json(report);
  } catch (err) {
    res.status(404).json({ success: false, error: err });
  }
});


// Builds the update for one Daily Progress Note Two save from the request
// body and the report as currently stored. Returns { updates }, or { error }
// with a 400 message.
function buildDailyReportUpdate(body, existingDoc, authUser) {
  let effectiveStatus = body.status;
  if (effectiveStatus === undefined) {
    effectiveStatus = existingDoc.status;
  }

  const updates = { ...body, lastEditDate: new Date() };
  // Once a shift is signed its entries are locked: only an admin-level
  // role can change them, and nobody can change the saved signature
  // itself. Locked values are kept from the stored report rather than
  // the request rejected - see utils/dailyProgressShiftLock.js.
  applySignedShiftLock(updates, existingDoc, isAdminUser(authUser));
  // createdBy/createdByName/homeId/createDate are set once at creation
  // and must stay immutable - strip them from every edit regardless of
  // what the request body claims, rather than letting an edit silently
  // reassign who the original author was, move the record into another
  // tenant, or backdate/postdate the creation audit trail.
  // completedShiftCount (below) is the same kind of field, so it's
  // stripped here too and only ever set explicitly in the COMPLETED
  // branch.
  delete updates.createdBy;
  delete updates.createdByName;
  delete updates.homeId;
  delete updates.completedShiftCount;
  // originalCreateDate/createDateEditedBy/createDateEditedAt are always
  // server-computed by applyCreateDateEdit below, never taken from the
  // request body.
  delete updates.originalCreateDate;
  delete updates.createDateEditedBy;
  delete updates.createDateEditedAt;
  // applyCreateDateEdit only reads createDate and originalCreateDate,
  // which the stored report already has.
  const createDateError = applyCreateDateEdit(updates, authUser, existingDoc);
  if (createDateError) return { error: createDateError };

  // Self-heal legacy selectedShifts (see the comment on
  // healLegacySelectedShifts above) whenever this save is touching
  // signatureSection at all, so the record converges to having the
  // field explicitly populated rather than relying on the positional
  // fallback forever.
  if (updates.signatureSection) {
    updates.signatureSection = healLegacySelectedShifts(updates.signatureSection);
  }

  if (effectiveStatus === "COMPLETED") {
    // The client always sends signatureSection alongside status, but
    // fall back to what's already persisted in case a caller updates
    // status without resending it. Checked as it will actually be saved
    // (after the signed-shift lock above).
    const signatureSection =
      updates.signatureSection !== undefined
        ? updates.signatureSection
        : existingDoc?.signatureSection;

    // AM+PM only gates a report becoming COMPLETED; one that already was
    // keeps the rule it was completed under.
    if (existingDoc.status === "COMPLETED") {
      const effectiveShiftCount =
        updates.shiftCount !== undefined ? updates.shiftCount : existingDoc.shiftCount;
      if (!hasAnyShiftSignature(signatureSection, effectiveShiftCount)) {
        return { error: LEGACY_MISSING_SIGNATURES_ERROR };
      }
    } else if (!hasRequiredShiftSignatures(signatureSection)) {
      return { error: MISSING_SIGNATURES_ERROR };
    }

    // completedShiftCount is set once, the first time a report becomes
    // COMPLETED, and never changed again afterward - unlike shiftCount,
    // which stays live/editable (e.g. adding a 3rd shift to an
    // already-completed 2-shift report; see DailyProgressTwo.js's
    // isNewlyRevealedShift, which depends on this staying put). If it's
    // already persisted, keep that historical value; otherwise backfill
    // it from the PERSISTED shiftCount (existingDoc, as of before this
    // update), not the requested/live one in req.body/updates. For a
    // legacy COMPLETED report that predates this field, the persisted
    // shiftCount is what it actually was at the time it was originally
    // completed - using the incoming shiftCount instead would let a
    // request that flips such a report from 2 to 3 shifts (to open up
    // the newly-added NOC signature) immediately persist
    // completedShiftCount=3, which locks that very NOC shift before its
    // signature was ever entered. The live shiftCount field itself
    // still gets the requested value as normal, via the ...req.body
    // spread above - this only changes what's captured as historical.
    if (existingDoc?.completedShiftCount != null) {
      updates.completedShiftCount = existingDoc.completedShiftCount;
    } else {
      const historicalShiftCount = existingDoc?.shiftCount;
      updates.completedShiftCount = historicalShiftCount === 2 ? 2 : 3;
    }
  }
  return { updates };
}

// UPDATE DAILY REPORT
// PUT route to update a report by homeId and reportId
router.put("/:homeId/:reportId", async (req, res) => {
  try {
    // Home-scoped auth is required unconditionally here (not just when
    // completing) - the update predicate below must be scoped to the
    // authenticated user's own home, which requires knowing who that is
    // on every edit, and req.params.homeId must actually match it.
    const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }

    // A $-prefixed top-level key in the body is a MongoDB update operator,
    // not a field name - see utils/rejectMongoOperators.js. Without this,
    // a caller could smuggle e.g. { $set: { homeId: "other-home" } }
    // alongside plain fields; MongoDB merges that into the update's
    // effective $set and applies it verbatim, bypassing the
    // createdBy/createdByName/homeId/createDate strip below, which only
    // ever covers those exact top-level key names.
    // A dotted key ({ "shiftSummary.shift1": ... }) would set one nested
    // path directly, past the signed-shift lock below, which works on whole
    // sections.
    if (containsMongoOperatorKey(req.body) || containsDottedKey(req.body)) {
      return res.status(400).json({ error: MONGO_OPERATOR_ERROR });
    }

    console.log(`Updating report: homeId=${req.params.homeId}, reportId=${req.params.reportId}`);
    console.log("Update payload:", req.body);

    // The record's status AFTER this update is applied - not just
    // whatever this particular request happens to send. Gating only on
    // `req.body.status === "COMPLETED"` would let a PUT that omits status
    // entirely (leaving an already-COMPLETED report COMPLETED) slip past
    // the signature check while still modifying the report's other
    // fields. Scoped to the authenticated user's own home too, so this
    // can't be used to read another tenant's data for a record this
    // request could never actually update anyway.
    //
    // The whole stored report is read once, up front: the signed-shift lock
    // below needs every section of it, and the status/shift-count checks
    // reuse it. A malformed :reportId is a report that doesn't exist.
    //
    // The save is conditional on the report being unchanged since it was
    // read (its lastEditDate, which every save sets): otherwise a save
    // racing one that adds a signature could, having read the report before
    // that signature existed, write an empty slot over it. If the report did
    // change in between, it's read again and the update rebuilt.
    let updatedReport = null;
    for (let attempt = 0; attempt < 3 && !updatedReport; attempt += 1) {
      const existingDoc = await findOrNullOnBadId(
        DailyReport.findOne({
          _id: req.params.reportId,
          homeId: authUser.homeId,
        }).lean()
      );
      if (!existingDoc) {
        return res.status(404).json({ error: "Report not found" });
      }
      const built = buildDailyReportUpdate(req.body, existingDoc, authUser);
      if (built.error) {
        return res.status(400).json({ error: built.error });
      }
      updatedReport = await DailyReport.findOneAndUpdate(
        // Scoped to the authenticated user's own home, not the URL's
        // :homeId (just a caller-supplied claim) - a record belonging to a
        // different home can never be matched, let alone edited. null also
        // matches a legacy report with no lastEditDate.
        {
          _id: req.params.reportId,
          homeId: authUser.homeId,
          lastEditDate: existingDoc.lastEditDate == null ? null : existingDoc.lastEditDate,
        },
        built.updates,
        { new: true }
      );
    }

    if (!updatedReport) {
      console.error("Report kept changing while saving");
      return res.status(409).json({
        error: "This report was changed by someone else while you were saving. Please try again.",
      });
    }

    console.log("Report updated successfully:", updatedReport._id);
    res.json(updatedReport);
  } catch (err) {
    console.error("Error updating report:", err);
    res.status(500).json({ error: "Failed to update Daily Report" });
  }
});

// This is a duplicate POST route and should be removed


// Admin-level roles only, logged in to the report's own home; only ever
// deletes a report in that home. Same rule as Incident Reports.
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
      data = await DailyReport.deleteOne({ _id: req.params.formId, homeId: authUser.homeId });
    } catch (e) {
      // A malformed id is a report that doesn't exist.
      if (e && e.name === "CastError") {
        return res.status(404).json({ error: "Report not found" });
      }
      throw e;
    }
    res.json(data);
  } catch (e) {
    console.error("Error deleting Daily Progress Two report:", e);
    res.status(500).json({ error: "Failed to delete Daily Report" });
  }
});

module.exports = router;