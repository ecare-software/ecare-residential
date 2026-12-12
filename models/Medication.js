const mongoose = require("mongoose");

const caregiverSchema = new mongoose.Schema({
  name: { type: String, default: "" },
  signature: { type: mongoose.Schema.Types.Mixed, default: "" },
  date: { type: Date, default: Date.now },
  initials: { type: String, default: "" },
  title: { type: String, default: "" },
});

// A medication error is flagged on the specific dose it happened on.
// Absent errorType means no error was recorded for that dose.
const MEDICATION_ERROR_TYPES = [
  "wrong_dose",
  "wrong_time",
  "wrong_medication",
  "missed_dose",
  "other",
];

// A dose entry. Since the "Log a dose" flow, entries are written only by
// routes/api/medicationRouter.js's dose endpoints, which stamp the logged*/
// administeredAt/late fields server-side. Older entries (typed into the grid
// before that) have just time/initials/amountRemaining.
const doseSchema = new mongoose.Schema(
  {
    // "HH:MM" (24h) for logged entries; free text on older entries.
    time: { type: String, default: "" },
    initials: { type: String, default: "" },
    amountRemaining: { type: String, default: "" },
    // The child refused this dose (shown as "*" in the log's time box).
    refused: { type: Boolean },
    errorType: { type: String, enum: MEDICATION_ERROR_TYPES },
    // Optional IncidentReport._id for the same child and home - checked
    // server-side in routes/api/medicationRouter.js, and only allowed on a
    // dose that has an errorType.
    linkedIncidentReportId: { type: String },

    // When the dose was given: the log's month + day + time, in the
    // logging browser's timezone (tzOffsetMinutes, as Date#getTimezoneOffset).
    administeredAt: { type: Date },
    tzOffsetMinutes: { type: Number },
    // Who recorded it and when (server clock) - the record must be updated
    // within 2 hours of administration; `late` is set when it wasn't.
    loggedBy: { type: String },
    loggedByName: { type: String },
    loggedAt: { type: Date },
    late: { type: Boolean },
    // Last correction after it was logged (by its logger within 2 hours,
    // or by an administrator).
    correctedBy: { type: String },
    correctedByName: { type: String },
    correctedAt: { type: Date },
  },
  { _id: false }
);

const logDaySchema = new mongoose.Schema(
  {
    day: { type: Number, required: true },
    doses: { type: [doseSchema], default: [] }
  },
  { _id: false }
);

const logTableSchema = new mongoose.Schema(
  {
    days: { type: [logDaySchema], default: [] }
  },
  { _id: false }
);


const singleMedicationSchema = new mongoose.Schema({
  medicationId: { type: String },
  id: { type: String },          // <-- frontend ID
  name: { type: String, default: "" },
  dosage: { type: String, default: "" },
  strength: { type: String, default: "" },
  frequency: { type: String, default: "" },
  otherFrequency: { type: String, default: "" },
  reasonPrescribed: { type: String, default: "" },
  prnReasonDetails: { type: String, default: "" },
  // Set by an administrator when the medication is stopped. A medication
  // with doses logged can't be removed from the log (that would erase part
  // of the cumulative record), so it's marked discontinued instead; staff
  // can no longer log doses for it, and it isn't carried into next month.
  discontinued: { type: Boolean, default: false },

  logTable: { type: logTableSchema, default: () => ({ days: [] }) }
});

const medicationLogSchema = new mongoose.Schema({
  createDate: { type: Date, default: Date.now },
  // Set once, the first time createDate is ever changed after creation by
  // an admin/supervisor (see utils/applyCreateDateEdit.js) - captures
  // what createDate originally was, and is never overwritten again
  // afterward, so the record's true original creation date is always
  // recoverable even after a correction.
  originalCreateDate: { type: Date },
  // Who/when createDate was last changed after creation. Absent if it's
  // never been edited post-creation.
  createDateEditedBy: { type: String },
  createDateEditedAt: { type: Date },
  homeId: { type: String },

  child: {
    childId: { type: String },
    name: { type: String, required: true },
  },
  childMeta_name: { type: String, default: "" },

  unit: { type: String, default: "" },
  monthYear: { type: String, default: "" },

  allergiesOrContraindications: { type: String, default: "" },
  childRefusal: { type: String, default: "" },
  prescriberName: { type: String, default: "" },
  prescriberPhone: { type: String, default: "" },
  pharmacyName: { type: String, default: "" },
  pharmacyPhone: { type: String, default: "" },

  medications: { type: [singleMedicationSchema], default: [] },
  // The earlier month's log this one's setup was copied from, when it was
  // started automatically for a new month (see POST /:homeId/month/:childId).
  carriedForwardFrom: { type: String },

  caregivers: { type: [caregiverSchema], default: [] },

  formType: { type: String, default: "Medication Log" },
  createdBy: { type: String, required: true },
  createdByName: { type: String, default: "" },
  approved: { type: Boolean, default: false },
  // Set server-side from the approving admin (routes/api/medicationRouter.js).
  approvedBy: { type: String },
  approvedByName: { type: String },
  approvedByDate: { type: Date },
  approvedSig: { type: Array },
  status: { type: String, default: "IN_PROGRESS" },
  lastEditDate: { type: Date, default: Date.now },
});

module.exports = mongoose.model("MedicationLog", medicationLogSchema);
module.exports.MEDICATION_ERROR_TYPES = MEDICATION_ERROR_TYPES;