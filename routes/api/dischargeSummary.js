const express = require("express");
const router = express.Router();

const DischargeSummary = require("../../models/DischargeSummary");
const Client = require("../../models/Client");
const {
  resolveHomeScopedUser,
  hasValidSignature,
  MISSING_SIGNATURE_ERROR,
} = require("../../utils/requireUserSignature");
const {
  containsMongoOperatorKey,
  MONGO_OPERATOR_ERROR,
} = require("../../utils/rejectMongoOperators");
const { applyCreateDateEdit } = require("../../utils/applyCreateDateEdit");
const { isAdminUser } = require("../../utils/adminRoles");
const {
  createDateError,
  dateOnlyError,
  resolveHomeClient,
  missingRequiredFields,
  canEditForm,
  lastEditedFields,
  submittedFields,
  unchangedSince,
  CONFLICT_ERROR,
  submittedByFilter,
} = require("../../utils/formIntegrity");

// Mirrors routes/api/clientRefusal.js - same auth, home scoping, field
// whitelist, and admin-only approval/delete. The one addition: submitting a
// Discharge Summary (moving it to COMPLETED) discharges the child - their
// Client record is marked inactive and given a discharge date. Drafts leave
// the child active.

const FORM_TYPE = "Discharge Summary";
const STATUSES = ["IN PROGRESS", "COMPLETED"];

const NOT_COMPLETED_APPROVAL_ERROR =
  "This Discharge Summary is still a draft. It can only be approved after it has been submitted.";
const NOT_ADMIN_APPROVAL_ERROR =
  "Only an administrator can approve or unapprove a Discharge Summary.";
const SUBMITTED_LOCKED_ERROR =
  "This Discharge Summary has been submitted and can only be edited by the staff member who submitted it or an administrator.";
const APPROVED_LOCKED_ERROR =
  "This Discharge Summary has been approved and can only be edited by an administrator.";
const CLIENT_REQUIRED_ERROR = "Please select a client from this home.";

// Required before a Discharge Summary can be COMPLETED (mirrors
// REQUIRED_FIELDS in client/src/components/Forms/DischargeSummary.js).
// Drafts may be partial. Transition fields are often unknown when the
// summary is written, so they're optional.
const REQUIRED_FIELDS = [
  { key: "noticeType", label: "Notice Type" },
  { key: "noticeDate", label: "Notice Date" },
  { key: "dischargeStatus", label: "Discharge Status" },
  { key: "summaryOfDischarge", label: "Summary of Discharge" },
  { key: "reasonForDischarge", label: "Reason for Discharge" },
  { key: "preparedBy", label: "Prepared By" },
];

// <input type="date"> values. Blank is allowed (on a draft, or for the
// optional effective date); anything entered must be a real date in range.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EARLIEST_DISCHARGE_DATE = "2000-01-01";
// The effective date may be ahead of the notice (a 14-day notice, say), but
// not implausibly far - a mistyped year would otherwise be copied onto the
// child's Face Sheet as their discharge date.
const MAX_DAYS_AHEAD = 366;

function effectiveDateError(value) {
  const label = "Effective Discharge Date";
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    typeof value !== "string" ||
    !DATE_RE.test(value) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    return `${label} must be a valid date.`;
  }
  const latest = new Date(Date.now() + MAX_DAYS_AHEAD * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  if (value < EARLIEST_DISCHARGE_DATE || value > latest) {
    return `${label} must be between ${EARLIEST_DISCHARGE_DATE} and one year from today.`;
  }
  return null;
}

function dateFieldError(fields) {
  // The notice has already been given, so it gets the shared not-in-the-
  // future / not-before-2000 rules every other form date uses.
  if (fields.noticeDate) {
    const error = dateOnlyError(fields.noticeDate, "Notice Date");
    if (error) return error;
  }
  if (fields.effectiveDischargeDate) {
    const error = effectiveDateError(fields.effectiveDischargeDate);
    if (error) return error;
  }
  return null;
}

// "Type of Discharge" options (mirrors DISCHARGE_TYPES in
// client/src/components/Forms/DischargeSummary.js). Blank is allowed.
const DISCHARGE_TYPES = ["24 hours", "7 days", "14 days", "30 days"];

function dischargeTypeError(fields) {
  const value = fields.dischargeType;
  if (value && !DISCHARGE_TYPES.includes(value)) {
    return `Type of Discharge must be one of: ${DISCHARGE_TYPES.join(", ")}.`;
  }
  return null;
}

// Every field a client may write on create/edit. Anything else in the body
// (createdBy, homeId, approvedBy*, ...) is ignored, so a field added to the
// model later can't become silently client-writable.
const EDITABLE_FIELDS = [
  "childMeta_name",
  "clientId",
  "childDob",
  "personId",
  "provider",
  "resourceId",
  // serviceType is not here: it was replaced by dischargeType, and older
  // summaries' values are kept read-only.
  "dischargeType",
  "noticeType",
  "noticeDate",
  "dischargeStatus",
  "summaryOfDischarge",
  "reasonForDischarge",
  "interventions",
  "functioningAndNeeds",
  "recommendations",
  "receivingPlacement",
  "effectiveDischargeDate",
  "currentHospital",
  "careCoordinatorAndCpsWorker",
  "cpsSupervisor",
  "documentationReviewed",
  "preparedBy",
];

// Free-text fields long enough to need more than toText's default limit.
const LONG_TEXT_FIELDS = [
  "dischargeStatus",
  "summaryOfDischarge",
  "reasonForDischarge",
  "interventions",
  "functioningAndNeeds",
  "recommendations",
  "documentationReviewed",
];

function toText(value, maxLength = 200) {
  return value === undefined || value === null ? "" : String(value).slice(0, maxLength);
}

// Copies only EDITABLE_FIELDS that are actually present in `body` - an
// edit that omits a field (e.g. an approval-only PUT from the report view)
// leaves it untouched rather than clearing it.
function pickEditableFields(body) {
  const picked = {};
  EDITABLE_FIELDS.forEach((field) => {
    if (body[field] === undefined) return;
    picked[field] = LONG_TEXT_FIELDS.includes(field)
      ? toText(body[field], 10000)
      : toText(body[field]);
  });
  return picked;
}

function approvalFields(approved, authUser) {
  return approved
    ? {
        approved: true,
        approvedBy: authUser.email,
        approvedByName: `${authUser.firstName} ${authUser.lastName}`,
        approvedByDate: new Date(),
        // The approver's own profile signature, looked up server-side -
        // never a signature the request supplies.
        approvedSig: authUser.signature,
      }
    : {
        approved: false,
        approvedBy: "",
        approvedByName: "",
        approvedByDate: null,
        approvedSig: [],
      };
}

const alreadyDischargedError = (name) =>
  `${name || "This child"} has already been discharged (they're Inactive on the Clients page). ` +
  "Reactivate them first if this summary should discharge them.";
const existingDraftError = (name) =>
  `${name || "This child"} already has a draft Discharge Summary. ` +
  "Open the Discharge Summary form and select them (or use Discharge on Manage Clients) to continue it.";

// Returned (400) whenever a request would give a child a second draft -
// from the checks below or the unique index on the model. The browser
// recognizes DRAFT_EXISTS and pauses autosave until the child is changed,
// rather than repeating the error on every autosave.
const DRAFT_EXISTS = "DRAFT_EXISTS";
const draftExistsBody = (name) => ({ error: existingDraftError(name), code: DRAFT_EXISTS });
// E11000 from the partial unique index in models/DischargeSummary.js: two
// requests raced past findOtherDraft for the same child.
const isDuplicateDraftError = (err) => Boolean(err && err.code === 11000);

// Whether the child is still active - the only children a summary may be
// started for or submitted for. null if they aren't a client of this home.
async function isClientActive(authUser, clientId) {
  try {
    const client = await Client.findOne({ _id: clientId, homeId: authUser.homeId }).select("active");
    if (!client) return null;
    return client.active !== false;
  } catch (e) {
    return null; // CastError from a malformed id
  }
}

// Another IN PROGRESS summary for this child, if there is one. Each child
// gets at most one draft, so the Discharge button and the form's child
// picker always resume the same one.
function findOtherDraft(authUser, clientId, excludeId) {
  const query = { homeId: authUser.homeId, clientId, status: "IN PROGRESS" };
  if (excludeId) query._id = { $ne: excludeId };
  return DischargeSummary.findOne(query).select("_id");
}

// Marks the summary's child inactive with a discharge date: the summary's
// effective discharge date, else the date it was created. (The browser sends
// createDate as local wall-clock time in ISO form, so its date part is the
// user's local date.) Scoped to the user's home. Returns whether it worked -
// the summary is already saved by then, so a failure is reported to the
// browser rather than failing the request.
async function dischargeClient(authUser, form) {
  try {
    const createDate = form.createDate ? new Date(form.createDate) : new Date();
    const dischargeDate =
      form.effectiveDischargeDate || createDate.toISOString().slice(0, 10);
    // Only a child who is still active - never move an earlier discharge's
    // date (the submit paths check this first; this guards a race).
    const result = await Client.updateOne(
      { _id: form.clientId, homeId: authUser.homeId, active: { $ne: false } },
      { $set: { active: false, childMeta_dischargeDate: dischargeDate } }
    );
    const matched = result.n !== undefined ? result.n : result.matchedCount;
    if (matched > 0) return "discharged";
    // Not updated: tell "someone else made them Inactive just now" apart
    // from a real failure, so the browser doesn't report an error for a
    // child who is in fact discharged.
    return (await isClientActive(authUser, form.clientId)) === false
      ? "alreadyInactive"
      : "failed";
  } catch (err) {
    console.error("Error discharging client from Discharge Summary:", err);
    return "failed";
  }
}

// What the response tells the browser about the child's record.
function dischargeResult(outcome) {
  return {
    clientDischarged: outcome === "discharged",
    clientAlreadyInactive: outcome === "alreadyInactive",
  };
}

router.post("/", async (req, res) => {
  let childName = "";
  try {
    const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.body.homeId);
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }

    const status = STATUSES.includes(req.body.status) ? req.body.status : "IN PROGRESS";
    if (status === "COMPLETED" && !hasValidSignature(authUser)) {
      return res.status(400).json({ error: MISSING_SIGNATURE_ERROR });
    }

    if (req.body.createDate) {
      const invalidCreateDate = createDateError(req.body.createDate);
      if (invalidCreateDate) {
        return res.status(400).json({ error: invalidCreateDate });
      }
    }
    const createDate = req.body.createDate ? new Date(req.body.createDate) : new Date();

    const fields = pickEditableFields(req.body);
    // The child must be a real client of this home; their name comes from
    // the Client record, never the request.
    const client = await resolveHomeClient(authUser, req.body.clientId);
    if (!client) {
      return res.status(400).json({ error: CLIENT_REQUIRED_ERROR });
    }
    Object.assign(fields, client);
    childName = client.childMeta_name;

    if ((await isClientActive(authUser, client.clientId)) === false) {
      return res.status(400).json({ error: alreadyDischargedError(client.childMeta_name) });
    }
    if (await findOtherDraft(authUser, client.clientId)) {
      return res.status(400).json(draftExistsBody(client.childMeta_name));
    }

    const invalidField = dateFieldError(fields) || dischargeTypeError(fields);
    if (invalidField) {
      return res.status(400).json({ error: invalidField });
    }
    if (status === "COMPLETED") {
      const missing = missingRequiredFields(fields, REQUIRED_FIELDS);
      if (missing.length) {
        return res.status(400).json({
          error: `Please complete the following field(s): ${missing.join(", ")}`,
        });
      }
    }

    const newDischargeSummary = new DischargeSummary({
      ...fields,
      // Identity and tenant come from the verified login, never the body.
      createdBy: authUser.email,
      createdById: String(authUser._id),
      createdByName: `${authUser.firstName} ${authUser.lastName}`,
      homeId: authUser.homeId,
      formType: FORM_TYPE,
      status,
      ...(status === "COMPLETED" ? submittedFields(authUser) : {}),
      createDate,
      ...lastEditedFields(authUser),
      approved: false,
    });

    const saved = await newDischargeSummary.save();
    const response = saved.toObject();
    if (status === "COMPLETED") {
      Object.assign(response, dischargeResult(await dischargeClient(authUser, saved)));
    }
    res.json(response);
  } catch (err) {
    if (isDuplicateDraftError(err)) {
      return res.status(400).json(draftExistsBody(childName));
    }
    console.error("Error creating Discharge Summary:", err);
    res.status(500).json({ error: "Failed to create Discharge Summary" });
  }
});

// Requires a verified login and scopes to that user's own home - the URL's
// homeId is only checked against it, never trusted.
router.get("/:homeId", async (req, res) => {
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }
  try {
    const query = { homeId: authUser.homeId };
    // The Discharge button looks for an existing draft for its child to
    // resume, rather than starting a second one.
    if (typeof req.query.clientId === "string" && req.query.clientId) {
      query.clientId = req.query.clientId;
    }
    if (req.query.status === "IN PROGRESS" || req.query.status === "COMPLETED") {
      query.status = req.query.status;
    }
    const dischargeSummaries = await DischargeSummary.find(query)
      .sort({ createDate: -1 })
      .setOptions({ allowDiskUse: true })
      .exec();
    res.json(dischargeSummaries);
  } catch (err) {
    res.status(500).json({ error: "Error loading Discharge Summaries" });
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

      if (searchString !== "none") {
        // Escaped - this is a name search, not a caller-supplied regex.
        const escaped = searchString.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        query.childMeta_name = { $regex: escaped, $options: "i" };
      }
      if (submittedAfter !== "none") {
        const after = new Date(submittedAfter);
        if (!Number.isNaN(after.getTime())) {
          query.createDate = { ...query.createDate, $gte: after };
        }
      }
      if (submittedBefore !== "none") {
        const before = new Date(submittedBefore);
        if (!Number.isNaN(before.getTime())) {
          query.createDate = { ...query.createDate, $lte: before };
        }
      }
      if (submittedByA !== "none") {
        Object.assign(query, submittedByFilter(submittedByA.split(",")));
      }
      if (approved !== "null") {
        query.approved = approved === "true";
      }

      const dischargeSummaries = await DischargeSummary.find(query)
        .sort({ createDate: -1 })
        .setOptions({ allowDiskUse: true })
        .exec();
      res.json(dischargeSummaries);
    } catch (err) {
      console.error("Error searching Discharge Summaries:", err);
      res.status(500).json({ error: "Error loading Discharge Summaries" });
    }
  }
);

router.put("/:homeId/:formId/", async (req, res) => {
  let childName = "";
  try {
    const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }
    if (containsMongoOperatorKey(req.body)) {
      return res.status(400).json({ error: MONGO_OPERATOR_ERROR });
    }

    const existing = await DischargeSummary.findOne({
      _id: req.params.formId,
      homeId: authUser.homeId,
    });
    if (!existing) {
      return res.status(404).json({ error: "Report not found" });
    }

    const isAdmin = isAdminUser(authUser);
    if (existing.approved && !isAdmin) {
      return res.status(403).json({ error: APPROVED_LOCKED_ERROR });
    }
    if (!canEditForm(authUser, existing)) {
      return res.status(403).json({ error: SUBMITTED_LOCKED_ERROR });
    }

    const editedFields = pickEditableFields(req.body);
    const updates = { ...editedFields, ...lastEditedFields(authUser) };

    // The child's name is only ever taken from the Client record. A changed
    // clientId must be a client of this home; an unchanged one is left as is.
    delete updates.childMeta_name;
    delete updates.clientId;
    if (req.body.clientId !== undefined && req.body.clientId !== existing.clientId) {
      // Once submitted, the child has been discharged - moving the summary
      // to another child would leave the wrong child inactive.
      if (existing.status === "COMPLETED") {
        return res.status(400).json({
          error: "The child on a submitted Discharge Summary can't be changed.",
        });
      }
      const client = await resolveHomeClient(authUser, req.body.clientId);
      if (!client) {
        return res.status(400).json({ error: CLIENT_REQUIRED_ERROR });
      }
      if ((await isClientActive(authUser, client.clientId)) === false) {
        return res.status(400).json({ error: alreadyDischargedError(client.childMeta_name) });
      }
      childName = client.childMeta_name;
      if (await findOtherDraft(authUser, client.clientId, existing._id)) {
        return res.status(400).json(draftExistsBody(client.childMeta_name));
      }
      Object.assign(updates, client);
    }

    // A submitted Discharge Summary stays submitted - COMPLETED never
    // reverts to IN PROGRESS.
    if (existing.status === "COMPLETED") {
      updates.status = "COMPLETED";
    } else if (STATUSES.includes(req.body.status)) {
      updates.status = req.body.status;
    }
    const isSubmitting = existing.status !== "COMPLETED" && updates.status === "COMPLETED";
    if (isSubmitting) {
      Object.assign(updates, submittedFields(authUser));
    }
    const effectiveStatus = updates.status || existing.status;
    // Editing or submitting a completed form needs the editor's signature;
    // an approval-only request doesn't.
    const changesContent = Object.keys(editedFields).length > 0 || isSubmitting;
    if (effectiveStatus === "COMPLETED" && changesContent && !hasValidSignature(authUser)) {
      return res.status(400).json({ error: MISSING_SIGNATURE_ERROR });
    }

    const invalidField = dateFieldError(updates) || dischargeTypeError(updates);
    if (invalidField) {
      return res.status(400).json({ error: invalidField });
    }

    if (effectiveStatus === "COMPLETED" && (isSubmitting || Object.keys(editedFields).length)) {
      const merged = { ...existing.toObject(), ...updates };
      const missing = missingRequiredFields(merged, REQUIRED_FIELDS);
      if (!merged.clientId) missing.unshift("Client");
      if (missing.length) {
        return res.status(400).json({
          error: `Please complete the following field(s): ${missing.join(", ")}`,
        });
      }
    }

    if (isSubmitting) {
      const clientId = updates.clientId || existing.clientId;
      if ((await isClientActive(authUser, clientId)) === false) {
        const name = updates.childMeta_name || existing.childMeta_name;
        return res.status(400).json({ error: alreadyDischargedError(name) });
      }
    }

    if (req.body.approved !== undefined) {
      if (!isAdmin) {
        return res.status(403).json({ error: NOT_ADMIN_APPROVAL_ERROR });
      }
      const approved = req.body.approved === true;
      if (approved && effectiveStatus !== "COMPLETED") {
        return res.status(400).json({ error: NOT_COMPLETED_APPROVAL_ERROR });
      }
      if (approved && !hasValidSignature(authUser)) {
        return res.status(400).json({ error: MISSING_SIGNATURE_ERROR });
      }
      Object.assign(updates, approvalFields(approved, authUser));
    }

    if (req.body.createDate !== undefined) {
      const invalidCreateDate = createDateError(req.body.createDate);
      if (invalidCreateDate) {
        return res.status(400).json({ error: invalidCreateDate });
      }
      updates.createDate = req.body.createDate;
      const createDateEditError = applyCreateDateEdit(updates, authUser, existing);
      if (createDateEditError) {
        return res.status(400).json({ error: createDateEditError });
      }
    }

    // Only if it's still in the status/approval state checked above.
    const updated = await DischargeSummary.findOneAndUpdate(
      { _id: req.params.formId, homeId: authUser.homeId, ...unchangedSince(existing) },
      { $set: updates },
      { new: true }
    );
    if (!updated) {
      const stillExists = await DischargeSummary.exists({
        _id: req.params.formId,
        homeId: authUser.homeId,
      });
      return stillExists
        ? res.status(409).json({ error: CONFLICT_ERROR })
        : res.status(404).json({ error: "Report not found" });
    }
    const response = updated.toObject();
    // Only on the draft -> submitted transition: later edits or approvals
    // of a submitted summary don't touch the child's record again (an admin
    // may have reactivated them since).
    if (isSubmitting) {
      Object.assign(response, dischargeResult(await dischargeClient(authUser, updated)));
    }
    res.json(response);
  } catch (err) {
    if (isDuplicateDraftError(err)) {
      return res.status(400).json(draftExistsBody(childName));
    }
    // Also catches a malformed :formId (CastError).
    console.error("Error updating Discharge Summary:", err);
    res.status(500).json({ error: "Failed to update Discharge Summary" });
  }
});

// Admin-only and home-scoped, matching the report view, which only shows
// Delete to admins. Deleting a summary does not reactivate the child - use
// Activate on the Manage Clients page for that.
router.delete("/:homeId/:formId/", async (req, res) => {
  try {
    const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }
    if (!isAdminUser(authUser)) {
      return res.status(403).json({ error: "Only an administrator can delete a form." });
    }
    const data = await DischargeSummary.deleteOne({
      _id: req.params.formId,
      homeId: authUser.homeId,
    });
    res.json(data);
  } catch (err) {
    console.error("Error deleting Discharge Summary:", err);
    res.status(500).json({ error: "Failed to delete Discharge Summary" });
  }
});

module.exports = router;
