const mongoose = require("mongoose");
const Schema = mongoose.Schema;

// A child's Indian Child Welfare Act (ICWA) compliance screening. Filled in
// right after a new client's Face Sheet is saved, and reachable later from
// the ICWA button on Manage Clients. Each child has exactly one screening,
// edited in place when new information comes in (dateScreened records the
// latest review). Answer values are checked in routes/api/icwaScreening.js.
const answer = { type: String, default: "" };

const IcwaScreeningSchema = new Schema({
  homeId: { type: String, required: true },
  clientId: { type: String, required: true },
  // Name at the time of the last save, for reference only - the form
  // shows the Face Sheet's current name, DOB and admission date.
  childMeta_name: { type: String },

  // "YYYY-MM-DD"
  dateScreened: answer,

  q1: answer,
  q2: answer,
  q3: answer,
  q4: answer,
  q5: answer,
  q5Detail: answer,
  q6: answer,
  q6Detail: answer,
  q7: answer,
  q7Detail: answer,
  q8: answer,
  q8Detail: answer,
  q9: answer,
  q10: answer,
  q10Detail: answer,
  q11: answer,
  q11Detail: answer,
  q12: answer,
  q12Detail: answer,
  q13: answer,
  q14: answer,
  q14Detail: answer,

  icwaStatus: answer,
  comments: answer,

  createdBy: { type: String },
  createdById: { type: String },
  createdByName: { type: String },
  createDate: { type: Date, default: Date.now },
  lastEditDate: { type: Date, default: Date.now },
  lastEditedBy: { type: String },
  lastEditedById: { type: String },
  lastEditedByName: { type: String },
});

// One screening per child.
IcwaScreeningSchema.index({ homeId: 1, clientId: 1 }, { unique: true });

module.exports = IcwaScreening = mongoose.model(
  "icwaScreening",
  IcwaScreeningSchema
);
