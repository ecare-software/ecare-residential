const express = require("express");
const router = express.Router();

const IncidentReport = require("../../models/IncidentReport");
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
const { resolveHomeClient } = require("../../utils/formIntegrity");
const { isAdminUser } = require("../../utils/adminRoles");
const { catchAsyncErrors } = require("../../utils/catchAsyncErrors");
const { findOrNullOnBadId } = require("../../utils/findOrNullOnBadId");
const { isReportOwner, backfillCreatedById } = require("../../utils/formOwnership");

const CLIENT_REQUIRED_ERROR = "Please select a client from this home.";
const NOT_OWNER_ERROR =
  "This Incident Report can only be edited by the staff member who wrote it (or an administrator).";

router.post("/", async (req, res) => {
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.body.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }

  if (req.body.status === "COMPLETED" && !hasValidSignature(authUser)) {
    return res.status(400).json({ error: MISSING_SIGNATURE_ERROR });
  }

  // The report's child, resolved within the caller's own home: clientId
  // and childMeta_name come from the Client record, never the request.
  // Other forms (e.g. a Medication Log's linked medication errors) match
  // reports to a child by this clientId, so it must always be stored.
  const client = await resolveHomeClient(authUser, req.body.clientId);
  if (!client) {
    return res.status(400).json({ error: CLIENT_REQUIRED_ERROR });
  }

  const newIncidentReport = new IncidentReport({
    nature_of_incident: req.body.nature_of_incident,

    other_incident_description: req.body.other_incident_description,

    clientId: client.clientId,

    childMeta_name: client.childMeta_name,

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

    createdBy: authUser.email,
    createdById: String(authUser._id),

    createdByName: `${authUser.firstName} ${authUser.lastName}`,

    lastEditDate: new Date().toISOString(),

    createDate: req.body.createDate,
    // ? req.body.createDate
    // : new Date(new Date().getTime() - new Date().getTimezoneOffset()*60000).toISOString(),

    // Sourced from the authenticated user, not the request body - a
    // record must belong to its creator's own home, never a home the
    // caller merely names.
    homeId: authUser.homeId,

    formType: "Incident Report",
    status: req.body.status,
  });

  newIncidentReport
    .save()
    .then((incidentReport) => res.json(incidentReport))
    .catch((e) => {
      console.log(e);
    });
});

// Both list GETs require a verified login and scope to that user's own
// home - the URL's homeId is only checked against it, never trusted.
router.get("/:homeId", catchAsyncErrors("Incident Reports", async (req, res) => {
  const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
  if (errorResponse) {
    return res.status(errorResponse.status).json(errorResponse.body);
  }
  IncidentReport.find({ homeId: authUser.homeId })
    .sort({ createDate: -1 }).setOptions({ allowDiskUse: true })
    .exec()
    .then((IncidentReports) => res.json(IncidentReports))
    .catch((err) => res.status(404).json({ success: false }));
}));

router.get(
  "/:homeId/:searchString" +
  "/:lastEditDateAfter/:lastEditDateBefore" +
  "/:childDOBAfter/:childDOBBefore" +
  "/:childDOAAfter/:childDOABefore" +
  "/:ethnicityA" +
  "/:submittedByA" +
  "/:approved",
  catchAsyncErrors("Incident Reports", async (req, res) => {
    const { authUser, errorResponse } = await resolveHomeScopedUser(req, req.params.homeId);
    if (errorResponse) {
      return res.status(errorResponse.status).json(errorResponse.body);
    }
    var findObj = {
      homeId: authUser.homeId,
    };
    //search string - escaped: this is a name search, not a caller-supplied regex
    if (req.params.searchString !== "none") {
      findObj["childMeta_name"] = {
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

    IncidentReport.find(findObj)
      .sort({ createDate: -1 }).setOptions({ allowDiskUse: true })
      .exec()
      .then((incidentReports) => res.json(incidentReports))
      .catch((err) => res.status(404).json({ success: err }));
  })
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

  // One read of the stored record, reused by every check below (owner,
  // status, child, createDate) so they all see the same version of it.
  // A malformed :formId is a report that doesn't exist (404), not a server
  // error.
  const existing = await findOrNullOnBadId(
    IncidentReport.findOne({
      _id: req.params.formId,
      homeId: authUser.homeId,
    }).select("createdBy createdById status clientId createDate originalCreateDate")
  );
  if (!existing) {
    return res.status(404).json({ error: "Report not found" });
  }

  // Every staff member in the home can VIEW every Incident Report (the
  // list GETs above are home-scoped only), but only its author or an
  // admin-level role may edit it - direct care staff get read-only access
  // to reports written by others.
  const callerIsOwner = isReportOwner(existing, authUser);
  if (!callerIsOwner && !isAdminUser(authUser)) {
    return res.status(403).json({ error: NOT_OWNER_ERROR });
  }

  // The record's status AFTER this update is applied - not just
  // whatever this particular request happens to send. Gating only on
  // `req.body.status === "COMPLETED"` would let a PUT that omits status
  // entirely (leaving an already-COMPLETED record COMPLETED) slip past
  // the signature check while still modifying the record's other fields.
  let effectiveStatus = req.body.status;
  if (effectiveStatus === undefined) {
    effectiveStatus = existing.status;
  }

  if (effectiveStatus === "COMPLETED" && !hasValidSignature(authUser)) {
    return res.status(400).json({ error: MISSING_SIGNATURE_ERROR });
  }

  const updatedLastEditDate = { ...req.body, lastEditDate: new Date() };

  // The child is only ever a canonical Client record of this home: a
  // changed clientId must resolve to one (and its name is taken from it);
  // otherwise the stored clientId/childMeta_name are left untouched - the
  // request can't relabel the report or point it at another child.
  delete updatedLastEditDate.childMeta_name;
  const requestedClientId = updatedLastEditDate.clientId;
  delete updatedLastEditDate.clientId;
  if (requestedClientId !== undefined) {
    if (requestedClientId !== (existing.clientId || "")) {
      const client = await resolveHomeClient(authUser, requestedClientId);
      if (!client) {
        return res.status(400).json({ error: CLIENT_REQUIRED_ERROR });
      }
      Object.assign(updatedLastEditDate, client);
    }
  }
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
  backfillCreatedById(updatedLastEditDate, existing, authUser, callerIsOwner);
  delete updatedLastEditDate.homeId;
  // originalCreateDate/createDateEditedBy/createDateEditedAt are always
  // server-computed by applyCreateDateEdit below, never taken from the
  // request body.
  delete updatedLastEditDate.originalCreateDate;
  delete updatedLastEditDate.createDateEditedBy;
  delete updatedLastEditDate.createDateEditedAt;
  if (updatedLastEditDate.createDate !== undefined) {
    const createDateError = applyCreateDateEdit(updatedLastEditDate, authUser, existing);
    if (createDateError) {
      return res.status(400).json({ error: createDateError });
    }
  }
  IncidentReport.updateOne(
    // Scoped to the authenticated user's own home, not the URL's :homeId
    // (just a caller-supplied claim) - a record belonging to a different
    // home can never be matched, let alone edited.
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
      data = await IncidentReport.deleteOne({ _id: req.params.formId, homeId: authUser.homeId });
    } catch (e) {
      data = { deletedCount: 0 }; // malformed id
    }
    if (!data.deletedCount) {
      return res.status(404).json({ error: "Report not found" });
    }
    res.json(data);
  } catch (err) {
    console.error("Error deleting Incident Report:", err);
    res.status(500).json({ error: "Failed to delete Incident Report" });
  }
});

module.exports = router;
