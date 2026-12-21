const express = require("express");
const router = express.Router();

const SeriousIncidentReport = require("../../models/SeriousIncidentReport");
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

const SHIFTS = ["shift1", "shift2", "shift3"];

// Ownership keys on createdById (the author's immutable user _id), not
// createdBy (their email, which an admin can change via /api/users/:id -
// keying on it would orphan a user's reports the moment their email
// changed). Reports saved before createdById existed have none, so those
// fall back to the email; the owner's next save backfills createdById (see
// the PUT handler) so they stop depending on it.
function ownerQuery(authUser) {
  return {
    $or: [
      { createdById: String(authUser._id) },
      { createdById: { $in: [null, ""] }, createdBy: authUser.email },
    ],
  };
}

function isReportOwner(report, authUser) {
  return report.createdById
    ? report.createdById === String(authUser._id)
    : report.createdBy === authUser.email;
}

const NOT_OWNER_ERROR =
  "This Serious Incident Report can only be edited by the staff member who started it (or an administrator). Please file your own report.";

router.post("/", async (req, res) => {
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.body.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }

  if (req.body.status === "COMPLETED" && !hasValidSignature(authUser)) {
    return res.status(400).json({ error: MISSING_SIGNATURE_ERROR });
  }

  const newSeriousIncidentReport = new SeriousIncidentReport({
    nature_of_incident: req.body.nature_of_incident,

    other_incident_description: req.body.other_incident_description,
    
    childMeta_name: req.body.childMeta_name,

    childMeta_gender: req.body.childMeta_gender,

    childMeta_dob: req.body.childMeta_dob,

    childMeta_dateOfAdmission: req.body.childMeta_dateOfAdmission,

    dateOfIncident: req.body.dateOfIncident,

    staff_involved_name: req.body.staff_involved_name,

    staff_involved_gender: req.body.staff_involved_gender,

    time_of_incident: req.body.time_of_incident,

    staff_witness_name: req.body.staff_witness_name,

    staff_witness_gender: req.body.staff_witness_gender,

    client_witness_name1: req.body.client_witness_name1,

    client_witness_gender1: req.body.client_witness_gender1,

    client_witness_dob1: req.body.client_witness_dob1,

    client_witness_doa1: req.body.client_witness_doa1,

    client_witness_name2: req.body.client_witness_name2,

    client_witness_gender2: req.body.client_witness_gender2,

    client_witness_dob2: req.body.client_witness_dob2,

    client_witness_doa2: req.body.client_witness_doa2,

    incident_explaination: req.body.incident_explaination,

    seperation: req.body.seperation,

    result: req.body.result,

    able_to_prevent: req.body.able_to_prevent,

    notification_made_to: req.body.notification_made_to,

    notification_made_date_time: req.body.notification_made_date_time,

    notification_made_by: req.body.notification_made_by,

    follow_up_results: req.body.follow_up_results,

    // Set from the verified authenticated user, not the request body -
    // createdBy is the record's permanent audit trail of who actually
    // created it and must not be spoofable.
    createdBy: authUser.email,
    createdById: String(authUser._id),

    createdByName: `${authUser.firstName} ${authUser.lastName}`,

    lastEditDate: new Date().toISOString(),

    createDate: req.body.createDate,

    // Also sourced from the authenticated user, not the request body - a
    // record must belong to its creator's own home, never a home the
    // caller merely names.
    homeId: authUser.homeId,

    formType: "Serious Incident Report",
    status: req.body.status,

    // The child this report is about - the key the status lookup above (and
    // the Daily Progress Two reminder) finds reports by. It has to be saved
    // on create: a report POSTed straight to COMPLETED never gets a later
    // PUT to add it, and would otherwise never be found.
    clientId: req.body.clientId,

    // Anything other than a known shift is dropped rather than rejected -
    // reports started outside Daily Progress Two legitimately have none.
    shift: SHIFTS.includes(req.body.shift) ? req.body.shift : undefined,
  });

  newSeriousIncidentReport
    .save()
    .then((seriousIncidentReport) => res.json(seriousIncidentReport))
    .catch((e) => {
      console.log(e);
    });
});

// Whether a Serious Incident Report already exists for a child on a given day
// (YYYY-MM-DD, matched against createDate or dateOfIncident), so callers - the
// Daily Progress Two reminder - don't have to download the home's whole report
// history to find out. Scoped to reports the requesting user created, and -
// when ?shift= is given - to that Daily Progress Two shift. Responds
// { status: "none" | "draft" | "done", draft }: "done" if any matching report
// is COMPLETED, otherwise "draft" with the newest not-completed one (draft is
// that single document, null otherwise).
router.get("/status/:homeId/:clientId/:day", async (req, res) => {
  // Returns a full incident document, so unlike the older list GETs this one
  // requires a verified login, and the home comes from that verified user -
  // the URL's homeId is only checked against it, never trusted.
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }
  const { clientId, day } = req.params;
  const homeId = authUser.homeId;
  const { shift } = req.query;
  if (shift !== undefined && !SHIFTS.includes(shift)) {
    return res.status(400).json({ error: "shift must be shift1, shift2, or shift3" });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return res.status(400).json({ error: "day must be YYYY-MM-DD" });
  }
  const dayStart = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(dayStart.getTime())) {
    return res.status(400).json({ error: "day must be YYYY-MM-DD" });
  }
  const nextDay = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  try {
    // Reports created before the POST handler persisted clientId have none
    // (and a report submitted straight to COMPLETED never got one added by a
    // later PUT), so they can't be found by ID. Read-only legacy lookup: also
    // accept a report with NO clientId whose child name matches this
    // client's name in this home. This errs toward finding an existing
    // report (and so not prompting for a duplicate) rather than missing it.
    let clientName = null;
    try {
      const client = await Client.findOne({ _id: clientId, homeId }).select("childMeta_name").lean();
      clientName = client && client.childMeta_name ? client.childMeta_name : null;
    } catch (e) {
      // not a valid client id - fall back to ID-only matching
    }
    const whoMatches = [{ clientId }];
    if (clientName) {
      whoMatches.push({ clientId: { $in: [null, ""] }, childMeta_name: clientName });
    }

    // createDate values are stored as local wall-clock time written as UTC, so a
    // day is a plain UTC range; dateOfIncident is a string, so it's a prefix match
    //
    // Only the requesting user's own reports for this shift count. Serious
    // Incident Reports aren't shared across shifts: a later shift must never
    // be handed an earlier shift's draft to reopen, and an earlier shift's
    // completed report doesn't satisfy a later shift's own obligation to
    // file one - even when the same person works both shifts. Reports with
    // no shift recorded (older ones, or ones started outside Daily Progress
    // Two) never match a shift-scoped lookup.
    const match = {
      homeId,
      ...(shift ? { shift } : {}),
      $and: [
        ownerQuery(authUser),
        { $or: whoMatches },
        {
          $or: [
            { createDate: { $gte: dayStart, $lt: nextDay } },
            { dateOfIncident: { $regex: `^${day}` } },
          ],
        },
      ],
    };
    const [completed, draft] = await Promise.all([
      SeriousIncidentReport.findOne({ ...match, status: "COMPLETED" }).select("_id").lean(),
      SeriousIncidentReport.findOne({ ...match, status: { $ne: "COMPLETED" } })
        .sort({ createDate: -1 })
        .lean(),
    ]);
    if (completed) return res.json({ status: "done", draft: null });
    if (draft) return res.json({ status: "draft", draft });
    return res.json({ status: "none", draft: null });
  } catch (e) {
    console.log(e);
    return res.status(500).json({ error: "Error checking Serious Incident Report status" });
  }
});

// Both list GETs require a verified login and scope to that user's own
// home - the URL's homeId is only checked against it, never trusted. Every
// staff member in the home may view every report (editing is limited to the
// author or an admin - see the PUT below).
router.get("/:homeId", async (req, res) => {
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }
  SeriousIncidentReport.find({ homeId: authUser.homeId })
    .sort({ createDate: -1 }).setOptions({ allowDiskUse: true })
    .exec()
    .then((IncidentReports) => res.json(IncidentReports))
    .catch((err) => res.status(404).json({ success: false }));
});

router.get(
  "/:homeId/:searchString" +
  "/:lastEditDateAfter/:lastEditDateBefore" +
  "/:childDOBAfter/:childDOBBefore" +
  "/:childDOAAfter/:childDOABefore" +
  "/:ethnicityA" +
  "/:submittedByA" +
  "/:approved",
  async (req, res) => {
    const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }
    var findObj = {
      homeId: authUser.homeId,
    };
    //search string - escaped: this is a name search, not a caller-supplied regex
    if (req.params.searchString !== "none") {
      findObj.childMeta_name = {
        $regex: req.params.searchString.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        $options: "i",
      };
    }

    //submitted
    if (
      req.params.lastEditDateAfter !== "none" &&
      req.params.lastEditDateBefore !== "none"
    ) {
      var dateAfter = new Date(req.params.lastEditDateAfter);
      var dateBefore = new Date(req.params.lastEditDateBefore);
      findObj["$and"] = [
        {
          createDate: {
            $gt: new Date(dateAfter.setDate(dateAfter.getDate() + 1)),
          },
        },
        {
          createDate: {
            $lt: new Date(dateBefore.setDate(dateBefore.getDate())),
          },
        },
      ];
    } else {
      //submittedAfter
      if (req.params.lastEditDateAfter !== "none") {
        var date = new Date(req.params.lastEditDateAfter);
        findObj.createDate = {
          $gt: new Date(date.setDate(date.getDate() + 1)),
        };
      }

      //submittedBefore
      if (req.params.lastEditDateBefore !== "none") {
        var date = new Date(req.params.lastEditDateBefore);
        findObj.createDate = {
          $lt: new Date(date.setDate(date.getDate())),
        };
      }
    }

    //child date of birth
    if (
      req.params.childDOBAfter !== "none" &&
      req.params.childDOBBefore !== "none"
    ) {
      var dobAfter = new Date(req.params.childDOBAfter);
      var dobBefore = new Date(req.params.childDOBBefore);
      findObj["$and"] = [
        {
          childMeta_dob: {
            $gt: new Date(
              dobAfter.setDate(dobAfter.getDate() + 1)
            ).toISOString(),
          },
        },
        {
          childMeta_dob: {
            $lt: new Date(dobBefore.setDate(dobBefore.getDate())).toISOString(),
          },
        },
      ];
    } else {
      //submittedAfter
      if (req.params.childDOBAfter !== "none") {
        var date = new Date(req.params.childDOBAfter);
        findObj.childMeta_dob = {
          $gt: new Date(date.setDate(date.getDate() + 1)),
        };
      }

      //submittedBefore
      if (req.params.childDOBBefore !== "none") {
        var date = new Date(req.params.childDOBBefore);
        findObj.childMeta_dob = {
          $lt: new Date(date.setDate(date.getDate())),
        };
      }
    }

    //child date of admission
    if (
      req.params.childDOAAfter !== "none" &&
      req.params.childDOABefore !== "none"
    ) {
      var doaAfter = new Date(req.params.childDOAAfter);
      var doaBefore = new Date(req.params.childDOABefore);
      findObj["$and"] = [
        {
          childMeta_dateOfAdmission: {
            $gte: new Date(
              doaAfter.setDate(doaAfter.getDate() + 1)
            ).toISOString(),
          },
        },
        {
          childMeta_dateOfAdmission: {
            $lte: new Date(
              doaBefore.setDate(doaBefore.getDate())
            ).toISOString(),
          },
        },
      ];
    } else {
      //submittedAfter
      if (req.params.childDOAAfter !== "none") {
        var date = new Date(req.params.childDOAAfter);
        findObj.childMeta_dateOfAdmission = {
          $gt: new Date(date.setDate(date.getDate() + 1)),
        };
      }

      //submittedBefore
      if (req.params.childDOABefore !== "none") {
        var date = new Date(req.params.childDOABefore);
        findObj.childMeta_dateOfAdmission = {
          $lt: new Date(date.setDate(date.getDate())),
        };
      }
    }
    // submitted by
    if (req.params.submittedByA !== "none") {
      findObj.createdBy = req.params.submittedByA;
    }

    if (req.params.approved !== "null") {
      findObj.approved = req.params.approved;
    }

    SeriousIncidentReport.find(findObj)
      .sort({ createDate: -1 }).setOptions({ allowDiskUse: true })
      .exec()
      .then((seriousIncidentReports) => res.json(seriousIncidentReports))
      .catch((err) => res.status(404).json({ success: err }));
  }
);

router.put("/:homeId/:formId/", async (req, res) => {
 try {
  // Home-scoped auth is required unconditionally here (not just when
  // completing) - the update predicate below must be scoped to the
  // authenticated user's own home, which requires knowing who that is on
  // every edit, and req.params.homeId must actually match it.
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
  if (containsMongoOperatorKey(req.body)) {
    return res.status(400).json({ error: MONGO_OPERATOR_ERROR });
  }

  // The record's status AFTER this update is applied - not just
  // whatever this particular request happens to send. Gating only on
  // `req.body.status === "COMPLETED"` would let a PUT that omits status
  // entirely (leaving an already-COMPLETED record COMPLETED) slip past
  // the signature check while still modifying the record's other fields.
  const existing = await SeriousIncidentReport.findOne({
    _id: req.params.formId,
    homeId: authUser.homeId,
  }).select("status createdBy createdById");
  if (!existing) {
    return res.status(404).json({ error: "Report not found" });
  }

  // A report belongs to whoever started it - other staff (e.g. a later
  // shift) can't edit, complete, or reopen it; each shift files its own
  // report rather than sharing one. This deliberately doesn't depend on the
  // report's status: gating only drafts let a non-owner PUT a COMPLETED
  // report back to "IN PROGRESS" (checked against the pre-update status),
  // turning it into a draft they'd mutated. Admin/supervisor roles (see
  // utils/adminRoles.js) are the exception - approval, and finishing a
  // draft left behind by someone who's no longer around to complete it.
  const callerIsOwner = isReportOwner(existing, authUser);
  if (!callerIsOwner && !isAdminUser(authUser)) {
    return res.status(403).json({ error: NOT_OWNER_ERROR });
  }

  let effectiveStatus = req.body.status;
  if (effectiveStatus === undefined) {
    effectiveStatus = existing.status;
  }

  if (effectiveStatus === "COMPLETED" && !hasValidSignature(authUser)) {
    return res.status(400).json({ error: MISSING_SIGNATURE_ERROR });
  }

  const updatedLastEditDate = { ...req.body, lastEditDate: new Date() };
  // createdBy/createdByName/homeId/createDate are set once at creation and
  // must stay immutable - strip them from every edit regardless of what
  // the request body claims, rather than letting an edit silently reassign
  // who the original author was, move the record into another tenant, or
  // (createDate) backdate/postdate the creation audit trail. Mirrors
  // routes/api/client.js's identical strip on its Face Sheet update.
  delete updatedLastEditDate.createdBy;
  delete updatedLastEditDate.createdById;
  delete updatedLastEditDate.createdByName;
  // Backfill a legacy (pre-createdById) report's owner id while its email
  // match still holds - only from the owner's own save, never an admin's.
  if (callerIsOwner && !existing.createdById) {
    updatedLastEditDate.createdById = String(authUser._id);
  }
  delete updatedLastEditDate.homeId;
  // shift is fixed at creation too - re-labelling a report as another
  // shift's would let one report satisfy several shifts.
  delete updatedLastEditDate.shift;
  // originalCreateDate/createDateEditedBy/createDateEditedAt are always
  // server-computed by applyCreateDateEdit below, never taken from the
  // request body.
  delete updatedLastEditDate.originalCreateDate;
  delete updatedLastEditDate.createDateEditedBy;
  delete updatedLastEditDate.createDateEditedAt;
  if (updatedLastEditDate.createDate !== undefined) {
    const existingForCreateDate = await SeriousIncidentReport.findOne(
      { _id: req.params.formId, homeId: authUser.homeId }
    ).select("createDate originalCreateDate");
    const createDateError = applyCreateDateEdit(updatedLastEditDate, authUser, existingForCreateDate);
    if (createDateError) {
      return res.status(400).json({ error: createDateError });
    }
  }
  SeriousIncidentReport.updateOne(
    // Scoped to the authenticated user's own home, not the URL's :homeId
    // (which is just a caller-supplied claim) - a record belonging to a
    // different home can never be matched, let alone edited, even if the
    // URL names it.
    { _id: req.params.formId, homeId: authUser.homeId },
    updatedLastEditDate
  )
    .then((data) => {
      // Mongoose 5's updateOne() result uses the legacy MongoDB driver
      // shape ({ n, nModified, ok }), not matchedCount/modifiedCount
      // (that's Mongoose 6+/the modern driver) - see routes/api/client.js's
      // identical check for the established convention in this codebase.
      // data.matchedCount here is always undefined, which would make this
      // 404 on every successful update.
      if (!data.n) {
        return res.status(404).json({ error: "Report not found" });
      }
      res.json(updatedLastEditDate);
    })
    .catch((e) => {
      console.log(e);
    });
 } catch (err) {
   // A malformed :formId (or any other unexpected DB error) throws from
   // the findOne preflight lookup above - without this, that rejection
   // would never reach the updateOne(...).catch() below (a separate
   // promise chain it never gets to), and since this is an async Express
   // 4 handler with no built-in async error forwarding, the request would
   // hang with no response instead of getting a clean error.
   console.error("Error updating report:", err);
   res.status(500).json({ error: "Failed to update report" });
 }
});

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
      data = await SeriousIncidentReport.deleteOne({ _id: req.params.formId, homeId: authUser.homeId });
    } catch (e) {
      data = { deletedCount: 0 }; // malformed id
    }
    if (!data.deletedCount) {
      return res.status(404).json({ error: "Report not found" });
    }
    res.json(data);
  } catch (err) {
    console.error("Error deleting Serious Incident Report:", err);
    res.status(500).json({ error: "Failed to delete Serious Incident Report" });
  }
});

module.exports = router;
