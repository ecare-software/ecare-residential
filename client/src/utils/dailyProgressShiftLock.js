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
