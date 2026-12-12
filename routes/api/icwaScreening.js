const express = require("express");
const router = express.Router();

const IcwaScreening = require("../../models/IcwaScreening");
const Client = require("../../models/Client");
const User = require("../../models/User");
const { verifyAuthToken } = require("../../utils/authToken");
const { FACESHEET_EDIT_ROLES } = require("../../utils/faceSheetEditRoles");

// The ICWA screening is part of the Face Sheet flow, so it follows the Face
// Sheet's access rules (routes/api/client.js): anyone in the child's home
// may read it; only Face Sheet editor roles may change it. Identity comes
// from the httpOnly authToken cookie and the user's home and role are
// looked up fresh; queries use the verified homeId, never the URL's.

const YES_NO = ["Yes", "No"];
const YES_NO_UNKNOWN = ["Yes", "No", "Unknown"];
const YES_NO_PENDING = ["Yes", "No", "Pending"];

// Allowed answers per question. Mirrors QUESTIONS in
// client/src/components/Clients/IcwaScreening.js.
const ANSWER_OPTIONS = {
  q1: YES_NO_UNKNOWN,
  q2: YES_NO_UNKNOWN,
  q3: YES_NO_UNKNOWN,
  q4: YES_NO_UNKNOWN,
  q5: YES_NO_UNKNOWN,
  q6: YES_NO_UNKNOWN,
  q7: YES_NO_UNKNOWN,
  q8: YES_NO_PENDING,
  q9: ["Yes", "No", "Not Applicable"],
  q10: ["Yes", "No", "Pending", "Not Applicable"],
  q11: YES_NO,
  q12: YES_NO_UNKNOWN,
  q13: YES_NO_PENDING,
  q14: YES_NO,
  icwaStatus: [
    "ICWA applies",
    "ICWA does not apply",
    "ICWA applicability pending/under review",
    "Insufficient information - additional inquiry/follow-up required",
  ],
};

const TEXT_FIELDS = [
  "q5Detail",
  "q6Detail",
  "q7Detail",
  "q8Detail",
  "q10Detail",
  "q11Detail",
  "q12Detail",
  "q14Detail",
  "comments",
];
const MAX_TEXT_LENGTH = 10000;

// The latest date that can be "today" for the person saving. The form uses
// the browser's local date, and the server's clock may be in a different
// timezone, so this allows for that (the same margin as the Medication Log's
// month check) rather than using the server's own date.
const latestAllowedDate = () => {
  const d = new Date(Date.now() + 14 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

// A real calendar day - Date alone rolls "2025-02-30" over to March 2.
const isRealDate = (value) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = m.slice(1).map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
};

// Builds the stored fields from the request body, taking only known keys
// (so nothing else - homeId, audit fields, $operators - can be written).
// Returns { fields } or { error }.
const readScreening = (body) => {
  const fields = {};
  const missing = [];

  for (const [key, options] of Object.entries(ANSWER_OPTIONS)) {
    const value = body[key];
    if (value === undefined || value === null || value === "") {
      missing.push(key === "icwaStatus" ? "Current ICWA Status" : `Question ${key.slice(1)}`);
      continue;
    }
    if (!options.includes(value)) {
      return { error: `Invalid answer for ${key}` };
    }
    fields[key] = value;
  }

  for (const key of TEXT_FIELDS) {
    const value = body[key] == null ? "" : body[key];
    if (typeof value !== "string" || value.length > MAX_TEXT_LENGTH) {
      return { error: `Invalid value for ${key}` };
    }
    fields[key] = value;
  }

  const date = body.dateScreened;
  if (!date) {
    missing.unshift("Date Screened");
  } else if (typeof date !== "string" || !isRealDate(date) || date < "2000-01-01") {
    return { error: "Date Screened is not a valid date" };
  } else if (date > latestAllowedDate()) {
    return { error: "Date Screened can't be in the future" };
  } else {
    fields.dateScreened = date;
  }

  if (missing.length) {
    return { error: `Please complete: ${missing.join(", ")}` };
  }
  return { fields };
};

// Sets req.authUser for a logged-in user of the URL's home.
const requireHomeUser = async (req, res, next) => {
  const decoded = verifyAuthToken(req.cookies?.authToken);
  if (!decoded) {
    return res
      .status(401)
      .json({ success: false, message: "Not authenticated" });
  }
  try {
    const user = await User.findOne({ email: decoded.email });
    if (!user || req.params.homeId !== user.homeId) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to view this client",
      });
    }
    req.authUser = user;
    next();
  } catch (e) {
    res
      .status(500)
      .json({ success: false, message: "Error verifying permissions" });
  }
};

// The child must exist in the user's home. Returns the client or null.
const findHomeClient = async (homeId, clientId) => {
  try {
    return await Client.findOne({ _id: clientId, homeId });
  } catch (e) {
    return null; // malformed id
  }
};

// Get a child's screening. Responds with null if there isn't one yet.
router.get("/:homeId/:clientId", requireHomeUser, async (req, res) => {
  const homeId = req.authUser.homeId;
  const client = await findHomeClient(homeId, req.params.clientId);
  if (!client) {
    return res
      .status(404)
      .json({ success: false, message: "Client not found" });
  }
  try {
    const screening = await IcwaScreening.findOne({
      homeId,
      clientId: String(client._id),
    });
    res.json(screening);
  } catch (e) {
    console.log(e);
    res
      .status(500)
      .json({ success: false, message: "Error loading ICWA screening" });
  }
});

const CONFLICT_MESSAGE =
  "Someone else saved this ICWA screening while you were editing it. " +
  "Reload it to see their changes, then make yours again.";

// Create or update a child's screening. The body carries
// `loadedLastEditDate`: the lastEditDate of the version the user opened
// (null if there was none), so a save can't silently overwrite someone
// else's newer one.
router.put("/:homeId/:clientId", requireHomeUser, async (req, res) => {
  const user = req.authUser;
  if (!FACESHEET_EDIT_ROLES.includes(user.jobTitle)) {
    return res.status(403).json({
      success: false,
      message: "You do not have permission to edit the ICWA screening",
    });
  }

  const client = await findHomeClient(user.homeId, req.params.clientId);
  if (!client) {
    return res
      .status(404)
      .json({ success: false, message: "Client not found" });
  }

  const { fields, error } = readScreening(req.body || {});
  if (error) {
    return res.status(400).json({ success: false, message: error });
  }

  const now = new Date();
  const userName = `${user.firstName} ${user.lastName}`;
  const scope = { homeId: user.homeId, clientId: String(client._id) };
  const update = {
    ...fields,
    childMeta_name: client.childMeta_name,
    lastEditDate: now,
    lastEditedBy: user.email,
    lastEditedById: String(user._id),
    lastEditedByName: userName,
  };

  const loaded = req.body.loadedLastEditDate;
  try {
    if (loaded) {
      const loadedDate = new Date(loaded);
      if (isNaN(loadedDate.getTime())) {
        return res
          .status(400)
          .json({ success: false, message: "Invalid loadedLastEditDate" });
      }
      const saved = await IcwaScreening.findOneAndUpdate(
        { ...scope, lastEditDate: loadedDate },
        { $set: update },
        { new: true }
      );
      if (!saved) {
        return res.status(409).json({ success: false, message: CONFLICT_MESSAGE });
      }
      return res.json(saved);
    }

    const saved = await IcwaScreening.create({
      ...scope,
      ...update,
      createdBy: user.email,
      createdById: String(user._id),
      createdByName: userName,
      createDate: now,
    });
    res.json(saved);
  } catch (e) {
    // Unique index: someone else created this child's screening first.
    if (e && e.code === 11000) {
      return res.status(409).json({ success: false, message: CONFLICT_MESSAGE });
    }
    console.log(e);
    res
      .status(500)
      .json({ success: false, message: "Error saving ICWA screening" });
  }
});

module.exports = router;
