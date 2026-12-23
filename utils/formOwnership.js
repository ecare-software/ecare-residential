// Who "owns" (wrote) a form record, for routes that let only the author - or
// an admin-level role - edit it.
//
// Ownership keys on createdById (the author's immutable User._id, as a
// string), not createdBy (their email, which an admin can change via
// /api/users/:id - keying on it would lock a user out of their own reports
// the moment their email changed). Records saved before a model had
// createdById have none, so those fall back to the email; routes backfill
// createdById on the owner's next save (see backfillCreatedById) so they
// stop depending on it.

// A Mongo filter matching records owned by authUser.
function ownerQuery(authUser) {
  return {
    $or: [
      { createdById: String(authUser._id) },
      { createdById: { $in: [null, ""] }, createdBy: authUser.email },
    ],
  };
}

// Whether an already-loaded record (selected with createdBy createdById)
// is owned by authUser.
function isReportOwner(report, authUser) {
  return report.createdById
    ? report.createdById === String(authUser._id)
    : report.createdBy === authUser.email;
}

// Records the owner's id on a legacy record (one with no createdById) while
// its email match still holds. Only from the owner's own save - never an
// admin's, which would hand the record to the admin.
function backfillCreatedById(update, existing, authUser, callerIsOwner) {
  if (callerIsOwner && !existing.createdById) {
    update.createdById = String(authUser._id);
  }
}

module.exports = { ownerQuery, isReportOwner, backfillCreatedById };
