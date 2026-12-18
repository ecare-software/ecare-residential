const mongoose = require("mongoose");
const Schema = mongoose.Schema;

// A child's Discharge Summary. Started from the "Discharge" button on the
// Manage Clients page (or the forms menu); submitting it (status COMPLETED)
// marks the child inactive and sets their discharge date - see
// routes/api/dischargeSummary.js.
const DischargeSummarySchema = new Schema({
  childMeta_name: {
    type: String,
  },
  clientId: {
    type: String,
  },

  // Header block. DOB / Person ID are prefilled from the Client record
  // (childMeta_dob / childMeta_cpsNumber) but stay editable.
  childDob: {
    type: String,
  },
  personId: {
    type: String,
  },
  provider: {
    type: String,
  },
  resourceId: {
    type: String,
  },
  // Replaced by dischargeType; kept read-only for summaries written before
  // then (not in EDITABLE_FIELDS in routes/api/dischargeSummary.js).
  serviceType: {
    type: String,
  },
  // One of DISCHARGE_TYPES in routes/api/dischargeSummary.js.
  dischargeType: {
    type: String,
  },
  noticeType: {
    type: String,
  },
  // "YYYY-MM-DD"
  noticeDate: {
    type: String,
  },

  dischargeStatus: {
    type: String,
  },
  summaryOfDischarge: {
    type: String,
  },
  reasonForDischarge: {
    type: String,
  },
  interventions: {
    type: String,
  },
  functioningAndNeeds: {
    type: String,
  },
  recommendations: {
    type: String,
  },

  // Transition information.
  receivingPlacement: {
    type: String,
  },
  // "YYYY-MM-DD". Copied to the Client's childMeta_dischargeDate on submit
  // (falling back to the submit date when left blank).
  effectiveDischargeDate: {
    type: String,
  },
  currentHospital: {
    type: String,
  },
  careCoordinatorAndCpsWorker: {
    type: String,
  },
  cpsSupervisor: {
    type: String,
  },

  documentationReviewed: {
    type: String,
  },
  // Name and title of the preparer, e.g. "Jane Doe, Executive Director".
  // The signature shown is the submitter's profile signature.
  preparedBy: {
    type: String,
  },

  createdBy: {
    type: String,
  },
  // The author's immutable User._id - see routes/api/SeriousIncidentReport.js.
  createdById: {
    type: String,
  },
  createdByName: {
    type: String,
  },
  // Whoever moved the form to COMPLETED - the form's signer (see
  // submittedFields in utils/formIntegrity.js).
  submittedBy: {
    type: String,
  },
  submittedById: {
    type: String,
  },
  submittedByName: {
    type: String,
  },
  submittedAt: {
    type: Date,
  },
  lastEditDate: {
    type: Date,
    default: Date.now,
  },
  lastEditedBy: {
    type: String,
  },
  lastEditedById: {
    type: String,
  },
  lastEditedByName: {
    type: String,
  },
  homeId: {
    type: String,
  },
  formType: {
    type: String,
  },
  approved: {
    type: Boolean,
    default: false,
  },
  approvedBy: {
    type: String,
  },
  approvedByName: {
    type: String,
  },
  approvedByDate: {
    type: Date,
  },
  approvedSig: {
    type: Array,
  },

  createDate: {
    type: Date,
  },
  // See models/BodyCheck.js - maintained by utils/applyCreateDateEdit.js.
  originalCreateDate: {
    type: Date,
  },
  createDateEditedBy: {
    type: String,
  },
  createDateEditedAt: {
    type: Date,
  },
  status: {
    type: String,
  },
});

// At most one draft per child, enforced by the database: the route checks
// first (findOtherDraft), but two requests at the same moment could both
// pass that check. A second IN PROGRESS insert (or move) for the same child
// fails with E11000, which the route reports as "already has a draft".
// Submitted summaries are outside the index, so a child can have any number.
DischargeSummarySchema.index(
  { homeId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { status: "IN PROGRESS" } }
);

module.exports = DischargeSummary = mongoose.model(
  "dischargeSummary",
  DischargeSummarySchema
);
