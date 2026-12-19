
const express = require("express");
const router = express.Router();

const Client = require("../../models/Client");
const User = require("../../models/User");
const { verifyAuthToken } = require("../../utils/authToken");

const IcwaScreening = require("../../models/IcwaScreening");
const { FACESHEET_EDIT_ROLES } = require("../../utils/faceSheetEditRoles");

// Face Sheet fields that must be non-empty, and the "none known" checkbox
// pairs where either the checkbox or the free-text field must be filled in.
// (mirrors validateForm() in client/src/components/Forms/FaceSheet.js)
const REQUIRED_FACESHEET_FIELDS = [
  { key: "childMeta_name", label: "Child's Name" },
  { key: "childMeta_dob", label: "Date of Birth" },
  { key: "childMeta_dateOfAdmission", label: "Date of Admission" },
  { key: "childMeta_caseWorker", label: "Case Worker Name" },
];

const ALLERGY_FIELD_PAIRS = [
  { textKey: "food1", flagKey: "noFoodAllergies", label: "Food Allergies" },
  {
    textKey: "drugAllergies",
    flagKey: "noDrugAllergies",
    label: "Medicine Allergies",
  },
  {
    textKey: "allergies",
    flagKey: "noKnownAllergies",
    label: "Other Allergies",
  },
];

// This route also serves the lightweight Activate/Deactivate toggle from
// Clients.js, which PUTs only `{ active }` and should stay available to any
// staff regardless of Face Sheet edit role. Every other request - every
// POST (create), and any PUT whose body is anything other than exactly
// { active } - must pass full Face Sheet authorization/validation below.
//
// Previously this was gated on the presence of childMeta_name, which let a
// caller bypass both requireFaceSheetEditAccess and validateFaceSheetFields
// entirely just by omitting that one field from an otherwise arbitrary
// POST/PUT payload (e.g. PUT { childMeta_caseWorker: "..." } with no
// childMeta_name would skip every check). isActiveOnlyToggle only exempts
// the one narrow, known-safe payload shape instead of trusting the absence
// of a single field.
const isActiveOnlyToggle = (req) => {
  if (req.method !== "PUT") return false;
  const keys = Object.keys(req.body || {});
  return keys.length === 1 && keys[0] === "active";
};

// Identity comes from the httpOnly authToken cookie (set at login, see
// routes/api/users.js), verified server-side - not a client-supplied field.
// Role is still looked up fresh from the DB on every request (not cached in
// the token), so a role change/demotion takes effect immediately.
//
// Authentication is required unconditionally, even for the { active }
// toggle - isActiveOnlyToggle only exempts the toggle from the Face Sheet
// editor *role* check below (any logged-in staff member may use it, same
// as the un-role-gated button in Clients.js), not from being logged in at
// all. Skipping auth entirely for the toggle would let a fully anonymous,
// unauthenticated caller flip active/inactive on any record.
//
// Also requires the authenticated user's own homeId (looked up fresh, not
// client-supplied) to match the home this request claims to act on -
// req.params.homeId for PUT, req.body.homeId for POST. Neither the URL nor
// the body's homeId is trusted by itself: the actual DB query in each route
// handler below scopes by req.authUser.homeId (set here), not by the
// client-supplied value, so a record belonging to a different home can
// never be read or written even if this check were somehow satisfied with
// a mismatched claim.
const requireFaceSheetEditAccess = async (req, res, next) => {
  const decoded = verifyAuthToken(req.cookies?.authToken);
  if (!decoded) {
    return res
      .status(401)
      .json({ success: false, message: "Not authenticated" });
  }

  try {
    const user = await User.findOne({ email: decoded.email });
    const claimedHomeId = req.params.homeId || req.body.homeId;
    if (!user || !claimedHomeId || claimedHomeId !== user.homeId) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to modify this Face Sheet",
      });
    }

    if (
      !isActiveOnlyToggle(req) &&
      !FACESHEET_EDIT_ROLES.includes(user.jobTitle)
    ) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to edit the Face Sheet",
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

// Read access to client records (full Face Sheets: SSN, Medicaid/CPS
// numbers, photo). Requires the authToken cookie, and the URL's homeId must
// match the authenticated user's own homeId (looked up fresh). Handlers
// still query by req.authUser.homeId, never the URL value.
const requireSameHomeReader = async (req, res, next) => {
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
        message: "You do not have permission to view these clients",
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

const validateFaceSheetFields = (req, res, next) => {
  if (isActiveOnlyToggle(req)) {
    return next();
  }

  const errors = [];

  // We already know (isActiveOnlyToggle, above) that this is a genuine Face
  // Sheet write, not the { active }-only toggle - so every one of these
  // fields is required, whether the key is present-but-empty or omitted
  // from the body entirely.
  REQUIRED_FACESHEET_FIELDS.forEach(({ key, label }) => {
    const value = req.body[key];
    if (!value || (typeof value === "string" && !value.trim())) {
      errors.push(label);
    }
  });

  ALLERGY_FIELD_PAIRS.forEach(({ textKey, flagKey, label }) => {
    const textValue = req.body[textKey];
    const textFilled =
      typeof textValue === "string" && textValue.trim().length > 0;
    if (!req.body[flagKey] && !textFilled) {
      errors.push(`${label} (enter allergies or check the "none known" box)`);
    }
  });

  if (errors.length > 0) {
    return res.status(400).json({
      success: false,
      message: `Please complete the following field(s): ${errors.join(
        ", "
      )}`,
    });
  }

  next();
};

// "Type of Placement" options (mirrors PLACEMENT_TYPES in
// client/src/components/Forms/FaceSheet.js). Blank is allowed, and so is a
// client's existing value from before these options (e.g. "24 hour") when
// it's saved back unchanged - the Face Sheet PUTs its whole state.
const PLACEMENT_TYPES = ["Emergency", "Non Emergency"];

const validatePlacementType = async (req, res, next) => {
  const value = req.body.childMeta_typeOfStay;
  if (value === undefined || value === "" || PLACEMENT_TYPES.includes(value)) {
    return next();
  }
  try {
    if (req.method === "PUT") {
      const existing = await Client.findOne(
        { _id: req.params.id, homeId: req.authUser.homeId },
        { childMeta_typeOfStay: 1 }
      );
      if (existing && existing.childMeta_typeOfStay === value) return next();
    }
    return res.status(400).json({
      success: false,
      message: `Type of Placement must be one of: ${PLACEMENT_TYPES.join(", ")}.`,
    });
  } catch (err) {
    console.error("Type of Placement check failed:", err);
    return res
      .status(500)
      .json({ success: false, message: "Error checking Type of Placement" });
  }
};

router.post(
  "/",
  requireFaceSheetEditAccess,
  validateFaceSheetFields,
  validatePlacementType,
  (req, res) => {
    const newClient = new Client({
      childMeta_name: req.body.childMeta_name,
      childMeta_photo: req.body.childMeta_photo,
      childMeta_gender: req.body.childMeta_gender,
      childMeta_dob: req.body.childMeta_dob,
      childMeta_age: req.body.childMeta_age,
      childMeta_religion: req.body.childMeta_religion,
      childMeta_ethnicity: req.body.childMeta_ethnicity,
      childMeta_dateOfAdmission: req.body.childMeta_dateOfAdmission,
      childMeta_dischargeDate: req.body.childMeta_dischargeDate,
      childMeta_typeOfStay: req.body.childMeta_typeOfStay,
      childMeta_medicaidNumber: req.body.childMeta_medicaidNumber,
      childMeta_cpsNumber: req.body.childMeta_cpsNumber,
      childMeta_ssn: req.body.childMeta_ssn,
      childMeta_caseWorker: req.body.childMeta_caseWorker,
      childMeta_caseWorkerPONumber: req.body.childMeta_caseWorkerPONumber,
      childMeta_referralAgency: req.body.childMeta_referralAgency,
      childMeta_referralDate: req.body.childMeta_referralDate,
      childMeta_levelOfCare: req.body.childMeta_levelOfCare,
      childMeta_levelOfCareOther: req.body.childMeta_levelOfCareOther,
      childMeta_region: req.body.childMeta_region,
      childMeta_county: req.body.childMeta_county,
      childMeta_streetAddress: req.body.childMeta_streetAddress,
      childMeta_state: req.body.childMeta_state,
      childMeta_city: req.body.childMeta_city,
      childMeta_zipcode: req.body.childMeta_zipcode,
      childMeta_placeOfBirth_streetAddress:
        req.body.childMeta_placeOfBirth_streetAddress,
      childMeta_placeOfBirth_state: req.body.childMeta_placeOfBirth_state,
      childMeta_placeOfBirth_city: req.body.childMeta_placeOfBirth_city,
      childMeta_placeOfBirth_zipcode: req.body.childMeta_placeOfBirth_zipcode,
      food1: req.body.food1,
      noFoodAllergies: req.body.noFoodAllergies,
      drugAllergies: req.body.drugAllergies,
      noDrugAllergies: req.body.noDrugAllergies,
      allergies: req.body.allergies,
      noKnownAllergies: req.body.noKnownAllergies,
      chronicHealthConditions: req.body.chronicHealthConditions,
      // Sourced from the verified authenticated user (requireFaceSheetEditAccess),
      // not the request body - otherwise any editor could attribute a Face
      // Sheet's creation to someone else's name/email.
      createdBy: req.authUser.email,
      createdByName: `${req.authUser.firstName} ${req.authUser.lastName}`,
      lastEditDate: new Date().toISOString(),

      createDate: new Date().toISOString(),

      // Already verified to equal req.authUser.homeId by
      // requireFaceSheetEditAccess - sourced from the verified value
      // directly rather than re-trusting the client-supplied one.
      homeId: req.authUser.homeId,
    });

    newClient
      .save()
      .then((client) => res.json(client))
      .catch((e) => {
        // Previously swallowed with no response, leaving the browser waiting
        // on a request that never finished.
        console.error("Error creating Face Sheet:", e);
        res
          .status(500)
          .json({ success: false, message: "Error saving the Face Sheet. Please try again." });
      });
  }
);

// Get single client by ID
router.get("/:clientId/:homeId/", requireSameHomeReader, async (req, res) => {
  try {
    const client = await Client.findOne({
      _id: req.params.clientId,
      homeId: req.authUser.homeId,
    });
    if (!client) {
      return res
        .status(404)
        .json({ success: false, message: "Client not found" });
    }
    res.json(client);
  } catch (e) {
    // Malformed clientId (CastError) lands here too.
    res.status(404).json({ success: false, message: "Client not found" });
  }
});

// Get all clients in a home
router.get("/:homeId", requireSameHomeReader, (req, res) => {
  const activeFilter = req.query.active;
  const filter = { homeId: req.authUser.homeId };
  if (activeFilter) {
    filter.active = true;
  }
  // ?summary=true returns only the fields the Manage Clients list renders.
  // Full records carry childMeta_photo as a base64 data URL, which made the
  // list payload grow with every photo uploaded.
  // The full (non-summary) list feeds the forms' client dropdowns, none of
  // which render the photo - so it's excluded here too. The Face Sheet loads
  // its photo through GET /:clientId/:homeId instead.
  const projection = req.query.summary
    ? "childMeta_name childMeta_dateOfAdmission childMeta_dischargeDate active homeId"
    : "-childMeta_photo";
  // Sorted in Node rather than with .sort(): with no index on childMeta_name,
  // Mongo sorts in memory and fails outright ("Sort exceeded memory limit of
  // 33554432 bytes") once a home's client documents pass 32MB. Order matches
  // the previous { childMeta_name: -1 } (missing names last).
  const nameOf = (c) =>
    typeof c.childMeta_name === "string" ? c.childMeta_name : "";
  Client.find(filter, projection)
    .lean()
    .exec()
    .then((clients) => {
      clients.sort((a, b) => {
        const an = nameOf(a);
        const bn = nameOf(b);
        return an < bn ? 1 : an > bn ? -1 : 0;
      });
      res.json(clients);
    })
    .catch((err) => {
      console.error(`GET /api/client/${req.params.homeId} failed:`, err);
      res.status(500).json({ success: false, message: "Error loading clients" });
    });
});

// Update a client by ID
router.put(
  "/:homeId/:id/",
  requireFaceSheetEditAccess,
  validateFaceSheetFields,
  validatePlacementType,
  (req, res) => {
    const updatedLastEditDate = { ...req.body, lastEditDate: new Date() };
    // Never let a record change which home owns it, nor rewrite its
    // creation audit trail (who created it, and when), via a routine edit.
    delete updatedLastEditDate.homeId;
    delete updatedLastEditDate.createdBy;
    delete updatedLastEditDate.createdByName;
    delete updatedLastEditDate.createDate;
    const filter = { _id: req.params.id, homeId: req.authUser.homeId };
    const toggle = isActiveOnlyToggle(req);
    // A full Face Sheet save never changes Active/Inactive - only the
    // Activate toggle and a submitted Discharge Summary do. The Face Sheet
    // PUTs its whole state, so a stale `active` loaded before a discharge
    // would otherwise silently reactivate the child.
    if (!toggle) {
      delete updatedLastEditDate.active;
    }
    // Reactivating an Inactive child (Activate on the Clients page) clears
    // their old discharge date - an active child has no discharge date, and
    // a later discharge (a Discharge Summary) sets a new one. The earlier
    // date stays on that child's submitted Discharge Summary. Only when the
    // record is actually inactive (active: false in the filter): a repeat or
    // stale { active: true } on an active child must not wipe a planned
    // discharge date entered on the Face Sheet.
    const reactivate =
      toggle && req.body.active === true
        ? Client.updateOne(
            { ...filter, active: false },
            { ...updatedLastEditDate, childMeta_dischargeDate: "" }
          )
        : Promise.resolve({ n: 0 });
    reactivate
      .then((reactivated) =>
        reactivated.n ? reactivated : Client.updateOne(filter, updatedLastEditDate)
      )
      .then((data) => {
        if (!data.n) {
          return res
            .status(404)
            .json({ success: false, message: "Client not found" });
        }
        res.json(data);
      })
      .catch((e) => {
        console.log(e);
        res.status(500).json({ success: false });
      });
  }
);

router.delete("/:homeId/:id/", async (req, res) => {
  const decoded = verifyAuthToken(req.cookies?.authToken);
  if (!decoded) {
    return res
      .status(401)
      .json({ success: false, message: "Not authenticated" });
  }

  let user;
  try {
    user = await User.findOne({ email: decoded.email });
    if (
      !user ||
      req.params.homeId !== user.homeId ||
      !FACESHEET_EDIT_ROLES.includes(user.jobTitle)
    ) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to delete this Face Sheet",
      });
    }
  } catch (e) {
    return res
      .status(500)
      .json({ success: false, message: "Error verifying permissions" });
  }

  // Scope by the verified user's own homeId, not the client-supplied URL
  // param, so a record belonging to a different home can never be deleted.
  Client.deleteOne({ _id: req.params.id, homeId: user.homeId })
    .then(async (data) => {
      if (!data.deletedCount) {
        return res
          .status(404)
          .json({ success: false, message: "Client not found" });
      }
      // The ICWA screening belongs to the Face Sheet - don't leave it behind.
      // The client is already deleted at this point, so a failure here is
      // logged rather than reported as a failed delete (a retry would only
      // get "Client not found").
      try {
        await IcwaScreening.deleteOne({
          homeId: user.homeId,
          clientId: String(req.params.id),
        });
      } catch (e) {
        console.error(
          `Client ${req.params.id} deleted, but removing its ICWA screening failed:`,
          e
        );
      }
      res.json(data);
    })
    .catch((e) => {
      console.log(e);
      res.status(500).json({ success: false });
    });
});

// NOTE: this second PUT handler on the same path is unreachable - Express
// dispatches only the first matching handler above. Left as-is; pre-existing,
// unrelated to the changes here.
router.put("/:homeId/:id/", (req, res) => {
  const active = req.body.active;
  Client.updateOne({ _id: req.params.id }, { active })
    .then((data) => {
      res.json(data);
    })
    .catch((e) => {
      console.log(e);
    });
});

module.exports = router;
