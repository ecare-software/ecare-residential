// Daily Progress Note Two: once a shift has been signed, that shift's
// entries are locked.
//
// - The shift's data (every section's shift1/shift2/shift3 value, its shift
//   summary, and its timeline column) can only be changed by an admin-level
//   role. For everyone else the stored values are kept, whatever the request
//   sends.
// - The signature itself (signature image, initials, title and shift for
//   that slot) is kept for everyone, admins included - the form never lets
//   anyone clear or replace a saved signature (DailyProgressTwo.js), and this
//   also stops a stale save, from a form opened before the shift was signed,
//   from wiping it out.
//
// Values are pinned rather than the request being rejected: the form always
// saves every section whole, so another shift's staff legitimately send the
// signed shift's values back unchanged on each save.
//
// Signature slot idx belongs to shift idx + 1 (slot 0 = shift1/AM,
// 1 = shift2/PM, 2 = shift3/NOC), matching the form's columns and the
// server's resolveAmPmSignature check.

const SHIFTS = ["shift1", "shift2", "shift3"];

// Sections whose rows store one value per shift ({ shift1, shift2, shift3 }).
const PER_SHIFT_SECTIONS = [
  "levelOfPrecaution",
  "hygieneCompleted",
  "dailyChoresCompleted",
  "medicationCompliance",
  "dailyIntake",
  "staffIntervention",
  "residentBehaviorPerformance",
  "recTherapeuticActivity",
  "shiftSummary",
];

const SIGNATURE_SLOT_FIELDS = ["signatures", "initials", "titles", "selectedShifts"];

function isValidSignatureImage(sig) {
  return typeof sig === "string" && sig.startsWith("data:image/") && sig.length > 100;
}

// The shift keys ("shift1"...) whose signature slot holds a saved signature.
function signedShifts(signatureSection) {
  const signatures = signatureSection?.signatures || [];
  return SHIFTS.filter((_, idx) => isValidSignatureImage(signatures[idx]));
}

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isShiftContainer = (obj) => isPlainObject(obj) && SHIFTS.some((s) => s in obj);

// Copies the stored value for `shift` into every { shift1, shift2, shift3 }
// container under `incoming`, recursing through nested rows. A row the
// request left out but which has a stored value for the shift is added back.
function pinShiftInSection(incoming, stored, shift) {
  if (!isPlainObject(incoming)) return;
  if (isShiftContainer(incoming) || isShiftContainer(stored)) {
    if (stored && stored[shift] !== undefined) incoming[shift] = stored[shift];
    else delete incoming[shift];
    return;
  }
  const keys = new Set([...Object.keys(incoming), ...Object.keys(stored || {})]);
  keys.delete("_id");
  keys.forEach((key) => {
    const storedChild = stored ? stored[key] : undefined;
    if (incoming[key] === undefined && isPlainObject(storedChild)) incoming[key] = {};
    if (isPlainObject(incoming[key])) pinShiftInSection(incoming[key], storedChild, shift);
  });
}

// Timeline entries are matched by timeLabel. A stored entry missing from the
// request keeps its value for the locked shift.
function pinShiftInTimeline(incoming, stored, shift) {
  if (!Array.isArray(incoming)) return incoming;
  const storedByLabel = new Map((stored || []).map((e) => [e.timeLabel, e]));
  const result = incoming.map((entry) => {
    if (!isPlainObject(entry)) return entry;
    const pinned = { ...entry };
    const storedEntry = storedByLabel.get(entry.timeLabel);
    if (storedEntry && storedEntry[shift] !== undefined) pinned[shift] = storedEntry[shift];
    else delete pinned[shift];
    return pinned;
  });
  const incomingLabels = new Set(result.map((e) => e && e.timeLabel));
  (stored || []).forEach((entry) => {
    if (!incomingLabels.has(entry.timeLabel) && entry[shift]) {
      result.push({ timeLabel: entry.timeLabel, [shift]: entry[shift] });
    }
  });
  return result;
}

function pinSignatureSlot(incomingSection, storedSection, idx) {
  SIGNATURE_SLOT_FIELDS.forEach((field) => {
    const storedArr = Array.isArray(storedSection?.[field]) ? storedSection[field] : [];
    const arr = Array.isArray(incomingSection[field]) ? [...incomingSection[field]] : [];
    while (arr.length <= idx) arr.push("");
    arr[idx] = storedArr[idx] !== undefined ? storedArr[idx] : "";
    incomingSection[field] = arr;
  });
}

// Applies the lock to an update (the request body, already copied) in place.
// `existing` is the stored report as a plain object; `isAdmin` says whether
// the caller may change signed shifts' data.
function applySignedShiftLock(updates, existing, isAdmin) {
  if (!existing) return updates;
  const locked = signedShifts(existing.signatureSection);
  if (locked.length === 0) return updates;

  // Saved signatures: kept for everyone.
  if (isPlainObject(updates.signatureSection)) {
    updates.signatureSection = { ...updates.signatureSection };
    locked.forEach((shift) => {
      pinSignatureSlot(updates.signatureSection, existing.signatureSection, SHIFTS.indexOf(shift));
    });
  }

  if (isAdmin) return updates;

  // Signed shifts' data: kept for everyone but admins.
  locked.forEach((shift) => {
    PER_SHIFT_SECTIONS.forEach((section) => {
      if (isPlainObject(updates[section])) {
        updates[section] = JSON.parse(JSON.stringify(updates[section]));
        pinShiftInSection(updates[section], existing[section], shift);
      }
    });
    if (updates.timeline !== undefined) {
      updates.timeline = pinShiftInTimeline(updates.timeline, existing.timeline, shift);
    }
  });

  // Hiding the NOC column would hide a signed NOC shift's entries.
  if (locked.includes("shift3") && Number(updates.shiftCount) === 2) {
    updates.shiftCount = existing.shiftCount === 2 ? 2 : 3;
  }
  return updates;
}

module.exports = {
  applySignedShiftLock,
  signedShifts,
  PER_SHIFT_SECTIONS,
};
