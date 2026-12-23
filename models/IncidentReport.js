const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const IncidentReportSchema = new Schema({
  nature_of_incident: {
    type: String,
    required: false,
  },
  other_incident_description:{
    type: String,
    required: false,
  },
  childMeta_name: {
    type: String,
  },
  childMeta_gender: {
    type: String,
  },
  childMeta_dob: {
    type: String,
  },
  childMeta_dateOfAdmission: {
    type: String,
  },
  dateOfIncident: {
    type: String,
  },
  staff_involved_name: {
    type: String,
  },
  staff_involved_gender: {
    type: String,
  },

  time_of_incident: {
    type: String,
  },
  staff_witness_name: {
    type: String,
  },
  staff_witness_gender: {
    type: String,
  },
  client_witness_name1: {
    type: String,
  },
  client_witness_gender1: {
    type: String,
  },
  client_witness_dob1: {
    type: String,
  },
  client_witness_doa1: {
    type: String,
  },
  client_witness_name2: {
    type: String,
  },
  client_witness_gender2: {
    type: String,
  },
  client_witness_dob2: {
    type: String,
  },
  client_witness_doa2: {
    type: String,
  },
  incident_explaination: {
    type: String,
  },
  seperation: {
    type: String,
  },
  result: {
    type: String,
  },
  able_to_prevent: {
    type: String,
  },
  follow_up_results: {
    type: String,
  },
  notification_made_to: {
    type: String,
  },
  notification_made_date_time: {
    type: String,
  },
  notification_made_by: {
    type: String,
  },
  createdBy: {
    type: String,
    required: false,
  },
  // The author's User._id, as a string. Unlike createdBy (their email,
  // which an admin can change), this never changes, so it's what ownership
  // checks key on. Absent on reports created before it was added - those
  // fall back to matching createdBy (see utils/formOwnership.js).
  createdById: {
    type: String,
  },
  createdByName: {
    type: String,
    required: false,
  },
  lastEditDate: {
    type: Date,
    default: new Date(),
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
    required: false,
  },
  approvedByName: {
    type: String,
    required: false,
  },
  approvedByDate: {
    type: Date,
  },
  approvedSig: {
    type: Array,
  },

  createDate: {
    type: Date,
    // default: new Date(),
  },
  // Set once, the first time createDate is ever changed after creation by
  // an admin/supervisor (see utils/applyCreateDateEdit.js) - captures
  // what createDate originally was, and is never overwritten again
  // afterward, so the record's true original creation date is always
  // recoverable even after a correction.
  originalCreateDate: {
    type: Date,
  },
  // Who/when createDate was last changed after creation. Absent if it's
  // never been edited post-creation.
  createDateEditedBy: {
    type: String,
  },
  createDateEditedAt: {
    type: Date,
  },
  clientId: {
    type: String,
  },
  status: {
    type: String,
  },
});

module.exports = IncidentReport = mongoose.model(
  "incidentReport",
  IncidentReportSchema
);
