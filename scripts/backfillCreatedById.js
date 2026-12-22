// One-time backfill: record the author's user id (createdById) on Incident
// Reports and Serious Incident Reports saved before that field existed.
//
// Why: ownership checks key on createdById, falling back to the author's
// email (createdBy) when a report has none - see utils/formOwnership.js. The
// app also fills createdById in when the author next saves the report, but a
// report whose author's email changes BEFORE that save can no longer be
// matched to them, and they'd see it read-only. Running this right after
// deploy (before any more email changes) closes that gap.
//
// Matching is deliberately conservative: a report is updated only when
// exactly one user in the report's own home has its createdBy email
// (case-insensitive). Anything else is listed as unresolved for manual
// review, never guessed.
//
// Usage (from the repo root):
//   node scripts/backfillCreatedById.js           # dry run: prints counts, writes nothing
//   node scripts/backfillCreatedById.js --apply   # writes createdById
//
// Re-running is harmless: each update only applies while the report still
// has no createdById.

const mongoose = require("mongoose");

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const MISSING_ID = { createdById: { $in: [null, ""] } };

// Works out which reports can be backfilled, without writing anything.
// Returns { matched: [{ reportId, userId }], unresolved: [{ reportId, createdBy, homeId, reason }] }.
async function planBackfill(ReportModel, UserModel) {
  const reports = await ReportModel.find(MISSING_ID)
    .select("_id createdBy homeId")
    .lean();
  const matched = [];
  const unresolved = [];
  for (const report of reports) {
    const base = { reportId: String(report._id), createdBy: report.createdBy, homeId: report.homeId };
    if (!report.createdBy || !report.homeId) {
      unresolved.push({ ...base, reason: "report has no createdBy or homeId" });
      continue;
    }
    const users = await UserModel.find({
      email: { $regex: `^${escapeRegex(report.createdBy.trim())}$`, $options: "i" },
      homeId: report.homeId,
    })
      .select("_id")
      .lean();
    if (users.length === 1) {
      matched.push({ reportId: base.reportId, userId: String(users[0]._id) });
    } else {
      unresolved.push({
        ...base,
        reason: users.length === 0 ? "no user in this home has that email" : `${users.length} users in this home share that email`,
      });
    }
  }
  return { matched, unresolved };
}

// Writes the matched ids. Each update is guarded on createdById still being
// missing, so a report the app has backfilled meanwhile is left alone.
async function applyBackfill(ReportModel, matched) {
  let updated = 0;
  for (const { reportId, userId } of matched) {
    const result = await ReportModel.updateOne(
      { _id: reportId, ...MISSING_ID },
      { $set: { createdById: userId } }
    );
    updated += result.nModified ?? result.modifiedCount ?? 0;
  }
  return updated;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const keys = require("../config/keys");
  const User = require("../models/User");
  const collections = [
    ["Incident Report", require("../models/IncidentReport")],
    ["Serious Incident Report", require("../models/SeriousIncidentReport")],
  ];

  await mongoose.connect(keys.mongoURI, { useNewUrlParser: true, useUnifiedTopology: true });
  try {
    console.log(apply ? "APPLY mode: writing createdById.\n" : "DRY RUN: nothing will be written. Re-run with --apply to write.\n");
    for (const [label, Model] of collections) {
      const { matched, unresolved } = await planBackfill(Model, User);
      console.log(`${label}: ${matched.length} matched, ${unresolved.length} unresolved`);
      unresolved.forEach((u) =>
        console.log(`  unresolved ${u.reportId} (home ${u.homeId}, createdBy ${u.createdBy}): ${u.reason}`)
      );
      if (apply) {
        const updated = await applyBackfill(Model, matched);
        console.log(`  updated ${updated}`);
      }
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { planBackfill, applyBackfill };
