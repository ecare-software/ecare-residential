import { isAdminUser } from "./AdminReportingRoles";

// Form types every staff member can see in the reports list, whoever wrote
// them. Incident Reports and Serious Incident Reports open read-only for
// direct care staff who didn't write them (see isIncidentReportReadOnly).
export const SHARED_FORM_TYPES = [
  "Daily Progress Note Two",
  "Medication Log",
  "Incident Report",
  "Serious Incident Report",
];

// Whether a non-admin user can see this form in the reports list. Admins
// see every form in their home.
export const canViewForm = (form, userObj) => {
  if (isAdminUser(userObj)) return true;
  return (
    form.createdBy === userObj.email ||
    // Staff who submitted (and so signed) a draft someone else started.
    form.submittedBy === userObj.email ||
    // Medication Destruction records its signers as witnesses, not
    // submittedBy: witness 1 (whoever submitted - possibly a handed-off
    // draft they didn't create) needs it for Return to Draft, and
    // witness 2 needs to find the form they're asked to co-sign.
    (form.formType === "Medication Destruction" &&
      (form.witness1Id === userObj._id || form.witness2Id === userObj._id)) ||
    SHARED_FORM_TYPES.includes(form.formType)
  );
};

// Whether a saved Incident Report / Serious Incident Report opens read-only
// for this user: everyone but its author and admin-level roles. Ownership
// mirrors the server (routes/api/SeriousIncidentReport.js isReportOwner):
// the immutable createdById when the report has one, else the author's
// email. Incident Reports have no createdById, so they always use email.
export const isIncidentReportReadOnly = (report, userObj) => {
  if (isAdminUser(userObj)) return false;
  const r = report || {};
  const isOwner = r.createdById
    ? r.createdById === String(userObj?._id)
    : r.createdBy === userObj?.email;
  return !isOwner;
};
