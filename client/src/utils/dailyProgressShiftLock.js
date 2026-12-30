import { isAdminUser } from "./AdminReportingRoles";

export const SHIFT_LABELS = ["AM", "PM", "NOC"];

const isSavedSignature = (sig) =>
  typeof sig === "string" && sig.startsWith("data:image/") && sig.length > 100;

// Column/slot indexes (0 = shift1/AM, 1 = shift2/PM, 2 = shift3/NOC) whose
// signature has been saved. Mirrors utils/dailyProgressShiftLock.js on the
// server.
export const signedShiftIndexes = (signatureSection) => {
  const signatures = signatureSection?.signatures || [];
  return [0, 1, 2].filter((idx) => isSavedSignature(signatures[idx]));
};

// The shift columns this user can no longer edit: every signed shift, unless
// they're an admin-level role. The server enforces the same rule.
export const lockedShiftIndexes = (signatureSection, userObj) =>
  isAdminUser(userObj) ? [] : signedShiftIndexes(signatureSection);

// "AM", "AM and PM", "AM, PM and NOC".
export const joinShiftNames = (indexes) => {
  const names = indexes.map((i) => SHIFT_LABELS[i]);
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
};

// After a save: the shifts whose saved signature isn't the one this form
// sent, so someone else signed them after the form was opened. The server
// keeps a signed shift's signature, and for non-admins its entries, whatever
// the form sent. Returns a message to show, or "" when there's nothing to say.
export const signedElsewhereNotice = (sentSignatures, savedSignatureSection, userObj) => {
  const sent = Array.isArray(sentSignatures) ? sentSignatures : [];
  const saved = savedSignatureSection?.signatures || [];
  const shifts = signedShiftIndexes(savedSignatureSection).filter((i) => sent[i] !== saved[i]);
  if (shifts.length === 0) return "";
  const names = joinShiftNames(shifts);
  const plural = shifts.length > 1;
  if (isAdminUser(userObj)) {
    return `The ${names} ${plural ? "shifts were" : "shift was"} signed by someone else while you had this form open, so ${plural ? "those signatures were" : "that signature was"} kept.`;
  }
  return `The ${names} ${plural ? "shifts were" : "shift was"} signed by someone else while you had this form open, so your changes to ${plural ? "those shifts" : "that shift"} were not saved. The form now shows what was saved.`;
};
