import React, { useState, useEffect, useRef } from "react";
import styled from "styled-components";
import "../../App.css";
import Cookies from "universal-cookie";
import { GetUserSig } from "../../utils/GetUserSig";
import ReactSignatureCanvas from "react-signature-canvas";
import axios from "axios";
import { isAdminUser } from "../../utils/AdminReportingRoles";

const cookies = new Cookies();

// How this form is split between roles (enforced server-side in
// routes/api/medicationRouter.js):
// - An administrator sets the log up: child, month, allergies, prescriber,
//   pharmacy and each medication's details.
// - Staff log each dose with the "Log a dose" panel - no re-entering the
//   setup. Every entry records who logged it and when, and is flagged if it
//   was logged more than 2 hours after the dose was given.
// - The month's grid below is the cumulative record, built from the saved
//   log (never edited directly).
// - A new month's log is started from the child's previous log
//   automatically when it's opened.

// Mirrors MEDICATION_ERROR_TYPES in models/Medication.js. `short` fits the
// log grid; `label` is used everywhere else.
const MEDICATION_ERROR_TYPES = [
  { value: "wrong_dose", short: "Dose", label: "Wrong dose" },
  { value: "wrong_time", short: "Time", label: "Wrong time" },
  { value: "wrong_medication", short: "Med", label: "Wrong medication" },
  { value: "missed_dose", short: "Miss", label: "Missed dose" },
  { value: "other", short: "Oth", label: "Other" },
];
const errorType = (value) => MEDICATION_ERROR_TYPES.find((t) => t.value === value) || {};

const FREQUENCIES = ["Daily", "Twice Daily", "Three Times Daily", "PRN (as Needed)"];

// Scheduled doses per day (mirrors DOSE_COUNTS in medicationRouter.js).
// PRN / Other have no fixed slots.
const getDoseCount = (frequency) => {
  switch (frequency) {
    case "Daily":
      return 1;
    case "Twice Daily":
      return 2;
    case "Three Times Daily":
      return 3;
    case "PRN (as Needed)":
    case "Other":
      return 0;
    default:
      return 1;
  }
};

const LATE_AFTER_MS = 2 * 60 * 60 * 1000;
const CORRECTION_WINDOW_MS = 2 * 60 * 60 * 1000;

const pad2 = (n) => String(n).padStart(2, "0");
const currentMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
};
const isValidMonth = (value) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value || "");
const monthParts = (monthYear) => monthYear.split("-").map(Number);
const daysInMonth = (monthYear) => {
  if (!isValidMonth(monthYear)) return 31;
  const [y, m] = monthParts(monthYear);
  return new Date(y, m, 0).getDate();
};
const monthLabel = (monthYear) => {
  if (!isValidMonth(monthYear)) return monthYear || "";
  const [y, m] = monthParts(monthYear);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
};
const nowTime = () => {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const localDateString = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

// The local Date a dose was given, from the log's month + day + "HH:MM".
const administeredDate = (monthYear, day, time) => {
  if (!isValidMonth(monthYear) || !/^\d{2}:\d{2}$/.test(time || "")) return null;
  const [y, m] = monthParts(monthYear);
  const [hh, mm] = time.split(":").map(Number);
  return new Date(y, m - 1, day, hh, mm);
};

const formatDateTime = (value) => {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

// Whether a dose slot holds a recorded dose (mirrors doseHasEntry server-side).
const doseHasEntry = (dose) =>
  !!(
    dose &&
    (dose.time || dose.initials || dose.amountRemaining || dose.loggedAt || dose.refused || dose.errorType)
  );

const medKey = (m) => String(m?.medicationId || m?.id || "");

const ageInYears = (dob) => {
  if (!dob) return null;
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const beforeBirthday =
    now.getMonth() < birth.getMonth() ||
    (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate());
  if (beforeBirthday) age -= 1;
  return age;
};

const clientName = (c) =>
  c?.childMeta_name || `${c?.child_firstName || ""} ${c?.child_lastName || ""}`.trim();

// The setup fields of the log's medications (what an administrator edits).
const setupMedsFrom = (log) => {
  if (Array.isArray(log?.medications) && log.medications.length > 0) {
    return log.medications.map((m, i) => ({
      medicationId: m.medicationId || "",
      id: m.id || m.medicationId || `${m.name || "med"}-${i}`,
      name: m.name || "",
      strength: m.strength || "",
      dosage: m.dosage || "",
      frequency: m.frequency || "",
      otherFrequency: m.otherFrequency || "",
      reasonPrescribed: m.reasonPrescribed || "",
      prnReasonDetails: m.prnReasonDetails || "",
      discontinued: !!m.discontinued,
    }));
  }
  return [];
};

// The medications with their dose grids, for the record view. Very old logs
// stored medicationName/logTables at the top level instead.
const recordMedsFrom = (log) => {
  if (Array.isArray(log?.medications) && log.medications.length > 0) return log.medications;
  const oldNames = Array.isArray(log?.medicationName) ? log.medicationName : [];
  return oldNames.map((name, idx) => ({
    id: `${name}-${idx}`,
    name,
    frequency: log.frequency || "",
    logTable: (log.logTables && log.logTables[idx]) || { days: [] },
  }));
};

const MedicationLog = ({
  effectiveUserObj: propEffectiveUserObj,
  userObj: propUserObj,
  secondaryUserObj,
  formData,
}) => {
  const cookieUser = cookies.get("userObj");
  const effectiveUserObj = propEffectiveUserObj || propUserObj || cookieUser || null;
  const homeId = effectiveUserObj?.homeId;
  const isAdmin = isAdminUser(effectiveUserObj);
  // Opened from Reports: the log is fixed. Opened from the menu: pick a
  // child and month, and that log is opened (or started).
  const openedFromReport = !!formData?._id;
  const today = localDateString(new Date());

  // The log as last saved on the server - the dose grid and entries come
  // from here, and dose saves update it.
  const [savedLog, setSavedLog] = useState(openedFromReport ? formData : null);
  const [currentFormId, setCurrentFormId] = useState(formData?._id || null);
  const [loadingLog, setLoadingLog] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [logNotice, setLogNotice] = useState("");

  const [clients, setClients] = useState([]);
  const [selectedChild, setSelectedChild] = useState({ id: "", name: "" });
  const [incidentReports, setIncidentReports] = useState([]);

  // Setup (administrator-editable).
  const [unit, setUnit] = useState("");
  const [monthYear, setMonthYear] = useState(openedFromReport ? formData.monthYear || "" : currentMonth());
  const [allergiesOrContraindications, setAllergiesOrContraindications] = useState("");
  const [childRefusal, setChildRefusal] = useState("");
  const [prescriberName, setPrescriberName] = useState("");
  const [prescriberPhone, setPrescriberPhone] = useState("");
  const [pharmacyName, setPharmacyName] = useState("");
  const [pharmacyPhone, setPharmacyPhone] = useState("");
  const [medications, setMedications] = useState([]);
  const [customMedication, setCustomMedication] = useState("");
  const [expanded, setExpanded] = useState({});

  // Caregiver signatures.
  const [caregiverNames, setCaregiverNames] = useState(["", ""]);
  const [signatures, setSignatures] = useState(["", ""]);
  const [initials, setInitials] = useState(["", ""]);
  const [titles, setTitles] = useState(["", ""]);
  const [sigDates, setSigDates] = useState([today, today]);
  const sigRefs = useRef([null, null]);

  const lockedForStaff = !!savedLog?.approved && !isAdmin;
  // Administrators can change the setup even on an approved log (as before).
  const canEditSetup = isAdmin;

  // Loads a log from the server into the form: setup, signatures and the
  // record view.
  const loadLog = (log) => {
    const formatDate = (d) => {
      if (!d) return today;
      const dt = new Date(d);
      return Number.isNaN(dt.getTime()) ? today : localDateString(dt);
    };
    setSavedLog(log);
    setCurrentFormId(log?._id || null);
    setUnit(log?.unit || "");
    if (log?.monthYear) setMonthYear(log.monthYear);
    setAllergiesOrContraindications(log?.allergiesOrContraindications || "");
    setChildRefusal(log?.childRefusal || "");
    setPrescriberName(log?.prescriberName || "");
    setPrescriberPhone(log?.prescriberPhone || "");
    setPharmacyName(log?.pharmacyName || "");
    setPharmacyPhone(log?.pharmacyPhone || "");
    const meds = setupMedsFrom(log);
    setMedications(meds);
    const exp = {};
    meds.forEach((m) => {
      exp[m.id] = true;
    });
    setExpanded(exp);
    const cg = log?.caregivers || [];
    setSignatures([0, 1].map((i) => cg[i]?.signature || ""));
    setInitials([0, 1].map((i) => cg[i]?.initials || ""));
    setTitles([0, 1].map((i) => cg[i]?.title || ""));
    setSigDates([0, 1].map((i) => formatDate(cg[i]?.date)));
    setCaregiverNames([0, 1].map((i) => cg[i]?.name || ""));
  };

  // A child without a log yet: blank setup for an administrator to fill in.
  const resetForNewLog = () => {
    setSavedLog(null);
    setCurrentFormId(null);
    setUnit("");
    setAllergiesOrContraindications("");
    setChildRefusal("");
    setPrescriberName("");
    setPrescriberPhone("");
    setPharmacyName("");
    setPharmacyPhone("");
    setMedications([]);
    setExpanded({});
    setSignatures(["", ""]);
    setInitials(["", ""]);
    setTitles(["", ""]);
    setSigDates([today, today]);
    setCaregiverNames(["", ""]);
  };

  useEffect(() => {
    if (openedFromReport) loadLog(formData);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData]);

  useEffect(() => {
    if (!homeId) return;
    axios
      .get(`/api/client/${homeId}?active=true`)
      .then(({ data }) => setClients(Array.isArray(data) ? data.filter((c) => c.active !== false) : []))
      .catch((err) => {
        console.error("Error fetching clients:", err);
        alert("Failed to load children list.");
      });
  }, [homeId]);

  // The report's child, even if they've been discharged since (then they're
  // not in the active-clients list and are shown as an extra option).
  useEffect(() => {
    if (!openedFromReport || !formData?.child?.childId) return;
    const match = clients.find((c) => c._id === formData.child.childId);
    setSelectedChild(
      match
        ? { id: match._id, name: clientName(match) }
        : { id: formData.child.childId, name: formData.child.name || "" }
    );
  }, [openedFromReport, formData, clients]);

  // Opened from the menu: open (or start) the chosen child's log for the
  // chosen month.
  useEffect(() => {
    if (openedFromReport || !homeId) return;
    setLogNotice("");
    setNeedsSetup(false);
    if (!selectedChild.id || !isValidMonth(monthYear)) {
      resetForNewLog();
      return;
    }
    let cancelled = false;
    setLoadingLog(true);
    axios
      .post(`/api/medication/${homeId}/month/${selectedChild.id}`, { monthYear })
      .then(({ data }) => {
        if (cancelled) return;
        if (data?.needsSetup) {
          resetForNewLog();
          setNeedsSetup(true);
          return;
        }
        loadLog(data.log);
        const notices = [];
        if (data.preview) {
          notices.push(
            `${selectedChild.name} doesn't have a log for ${monthLabel(monthYear)} yet. It uses the medication information from their previous Medication Log, and is saved when the first dose or signature is recorded.`
          );
        } else if (data.carriedForward) {
          notices.push(
            `This month's log was started from ${selectedChild.name}'s previous Medication Log. The dose record below starts empty.`
          );
        }
        if (data.otherLogsThisMonth > 0) {
          notices.push(
            `${selectedChild.name} has ${data.otherLogsThisMonth} older Medication Log${
              data.otherLogsThisMonth === 1 ? "" : "s"
            } for this month from before the "Log a dose" update. You can find ${
              data.otherLogsThisMonth === 1 ? "it" : "them"
            } under Reports.`
          );
        }
        setLogNotice(notices.join(" "));
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("Error opening medication log:", err);
        resetForNewLog();
        alert(err?.response?.data?.error || "Failed to open the Medication Log.");
      })
      .finally(() => {
        if (!cancelled) setLoadingLog(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedFromReport, homeId, selectedChild.id, monthYear]);

  useEffect(() => {
    if (!homeId || !selectedChild.id) {
      setIncidentReports([]);
      return;
    }
    let cancelled = false;
    axios
      .get(`/api/medication/${homeId}/incidentReports/${selectedChild.id}`)
      .then(({ data }) => {
        if (!cancelled) setIncidentReports(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        if (!cancelled) setIncidentReports([]);
      });
    return () => {
      cancelled = true;
    };
  }, [homeId, selectedChild.id]);

  // ---------------------------------------------------------------------
  // Caregiver signatures
  // ---------------------------------------------------------------------

  // A caregiver signature counts as captured if it's been drawn on the
  // canvas this session, or already stored on the form from a prior save.
  const isCaregiverSignatureCaptured = (idx) => {
    const ref = sigRefs.current[idx];
    let hasDrawn = false;
    try {
      hasDrawn = !!(ref && typeof ref.isEmpty === "function" && !ref.isEmpty());
    } catch (err) { /* ignore */ }
    const stored = signatures[idx];
    const hasStored = !!(
      stored &&
      ((typeof stored === "string" && stored.startsWith("data:")) ||
        (Array.isArray(stored) && stored.length > 0))
    );
    return hasDrawn || hasStored;
  };
  const areAllCaregiverSignaturesValid = () => [0, 1].every(isCaregiverSignatureCaptured);

  useEffect(() => {
    signatures.forEach((sig, i) => {
      const ref = sigRefs.current[i];
      if (!ref) return;
      try {
        ref.clear();
        if (Array.isArray(sig) && sig.length > 0) {
          ref.fromData(sig);
        } else if (typeof sig === "string" && sig.startsWith("data:")) {
          ref.fromDataURL(sig);
        }
      } catch (err) { /* ignore */ }
    });
  }, [signatures]);

  const fetchUserSignatureRaw = async (user) => {
    if (!user) return null;
    try {
      const res = user.email && user.homeId
        ? await GetUserSig(user.email, user.homeId)
        : user._id
          ? await GetUserSig(user._id)
          : null;
      return res?.data?.signature || null;
    } catch (err) {
      console.error("Error fetching signature:", err);
      return null;
    }
  };

  const loggedInUserMatchesSlot = (slotIndex) => {
    const logged = effectiveUserObj;
    if (!logged) return false;
    if (!signatures[slotIndex]) return true;
    const caregiver = savedLog?.caregivers?.[slotIndex];
    if (caregiver && caregiver.name) {
      return caregiver.name === `${logged.firstName} ${logged.lastName}`.trim();
    }
    return false;
  };

  const setAt = (setter, idx, value) =>
    setter((prev) => {
      const next = [...prev];
      next[idx] = value;
      return next;
    });

  const handleSetSignature = async (idx) => {
    if (!effectiveUserObj || !loggedInUserMatchesSlot(idx)) return;
    const sig = await fetchUserSignatureRaw(effectiveUserObj);
    if (!sig) return;
    const ref = sigRefs.current[idx];
    if (ref) {
      ref.clear();
      if (Array.isArray(sig)) ref.fromData(sig);
      else if (typeof sig === "string") ref.fromDataURL(sig);
    }
    setAt(setSignatures, idx, sig);
    setAt(setInitials, idx, `${effectiveUserObj.firstName?.[0] || ""}${effectiveUserObj.lastName?.[0] || ""}`);
    setAt(setTitles, idx, effectiveUserObj.jobTitle || "");
    setAt(setSigDates, idx, today);
    setAt(setCaregiverNames, idx, `${effectiveUserObj.firstName} ${effectiveUserObj.lastName}`.trim());
  };

  const handleClearSignature = (idx) => {
    const ref = sigRefs.current[idx];
    if (ref && typeof ref.clear === "function") ref.clear();
    setAt(setSignatures, idx, "");
    setAt(setInitials, idx, "");
    setAt(setTitles, idx, "");
    setAt(setSigDates, idx, today);
    setAt(setCaregiverNames, idx, "");
  };

  // ---------------------------------------------------------------------
  // Medication setup (administrators)
  // ---------------------------------------------------------------------

  const medicationOptions = [
    "Ritalin", "Concerta", "Metadate", "Focalin",
    "Adderall", "Adderall XR", "Vyvanse", "Dexedrine",
    "Atomoxetine (Strattera)",
    "Guanfacine ER (Intuniv)",
    "Clonidine ER (Kapvay)",
    "Fluoxetine (Prozac)",
    "Sertraline (Zoloft)",
    "Escitalopram (Lexapro)",
    "Fluvoxamine (Luvox – often for OCD)",
    "Venlafaxine (Effexor)",
    "Duloxetine (Cymbalta)",
    "Risperidone (Risperdal)",
    "Aripiprazole (Abilify)",
    "Quetiapine (Seroquel)",
    "Olanzapine (Zyprexa)",
    "Lithium",
    "Valproate / Divalproex (Depakote)",
    "Lamotrigine (Lamictal)",
    "Carbamazepine (Tegretol)",
    "Buspirone (Buspar)",
    "Hydroxyzine (Vistaril/Atarax)",
    "Melatonin",
    "Clonidine",
    "Trazodone",
    "Bupropion (Wellbutrin)",
    "Alpha agonists (clonidine/guanfacine)",
    "Medications for tic disorders/Tourette’s",
  ];

  const addMedicationByName = (name) => {
    if (!name || medications.some((m) => m.name === name)) return;
    const newMed = {
      medicationId: "",
      id: `${name}-${Date.now()}`,
      name,
      strength: "",
      dosage: "",
      frequency: "",
      otherFrequency: "",
      reasonPrescribed: "",
      prnReasonDetails: "",
      discontinued: false,
    };
    setMedications((prev) => [...prev, newMed]);
    setExpanded((prev) => ({ ...prev, [newMed.id]: true }));
  };

  const savedMedByKey = (med) =>
    (savedLog?.medications || []).find(
      (m) => (med.medicationId && m.medicationId === med.medicationId) || m.id === med.id
    );
  // A medication with doses logged can't be removed (that would erase part
  // of the record) - only marked discontinued.
  const medHasLoggedDoses = (med) => {
    const saved = savedMedByKey(med);
    return (saved?.logTable?.days || []).some((d) => (d.doses || []).some(doseHasEntry));
  };

  const removeMedicationById = (id) => {
    setMedications((prev) => prev.filter((m) => m.id !== id));
    setExpanded((prev) => {
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
  };

  const updateMedicationField = (medIndex, field, value) => {
    setMedications((prev) => {
      const next = [...prev];
      next[medIndex] = { ...next[medIndex], [field]: value };
      return next;
    });
  };

  // ---------------------------------------------------------------------
  // Saving the form (setup, signatures, Finish Later / Submit)
  // ---------------------------------------------------------------------

  // A month opened from the menu with no log yet is a preview (no _id) built
  // from the child's previous log; it's saved ("started") only when
  // something is first recorded on it. Returns the saved log.
  // Saves the preview. `startedNow` is false if someone else had already
  // started this month's log - the response is then their log.
  const startPreview = async () => {
    const { data } = await axios.post(`/api/medication/${homeId}/month/${selectedChild.id}`, {
      monthYear: savedLog?.monthYear || monthYear,
      start: true,
    });
    if (!data?.log?._id) throw new Error("This month's log couldn't be started.");
    return { log: data.log, startedNow: data.startedNow === true };
  };
  // For logging a dose: adding a dose is safe on whichever log exists.
  const ensureSavedLog = async () => (savedLog?._id ? savedLog : (await startPreview()).log);

  const buildPayload = (status, isCreate) => {
    const caregivers = [0, 1].map((i) => {
      const ref = sigRefs.current[i];
      let sig = signatures[i];
      try {
        if (ref && typeof ref.isEmpty === "function" && !ref.isEmpty()) sig = ref.toDataURL();
      } catch (err) { /* ignore */ }
      return {
        name: caregiverNames[i] || savedLog?.caregivers?.[i]?.name || "",
        signature: sig,
        date: sigDates[i] || today,
        initials: initials[i],
        title: titles[i],
      };
    });

    // Staff saves carry only what staff can change - the server ignores
    // setup fields from non-administrators anyway.
    if (!isAdmin) {
      return { homeId, caregivers, status };
    }
    return {
      // createDate only for a brand-new record - re-sending it on every
      // PUT would be treated as an admin back-dating the record.
      ...(isCreate ? { createDate: new Date() } : {}),
      homeId,
      child: { childId: selectedChild.id || "", name: selectedChild.name || "" },
      unit,
      monthYear,
      allergiesOrContraindications,
      childRefusal,
      prescriberName,
      prescriberPhone,
      pharmacyName,
      pharmacyPhone,
      // Setup only - dose entries are saved by the dose panel, never here.
      medications: medications.map((m) => ({
        medicationId: m.medicationId || undefined,
        id: m.id,
        name: m.name,
        strength: m.strength,
        dosage: m.dosage,
        frequency: m.frequency,
        otherFrequency: m.otherFrequency,
        reasonPrescribed: m.reasonPrescribed,
        prnReasonDetails: m.prnReasonDetails,
        discontinued: !!m.discontinued,
      })),
      caregivers,
      formType: "Medication Log",
      status,
    };
  };

  // One save at a time - a second click while a save is running would
  // otherwise send a second save. The buttons are disabled meanwhile too.
  const saveInFlight = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const runOneSave = async (save) => {
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    setIsSaving(true);
    try {
      await save();
    } finally {
      saveInFlight.current = false;
      setIsSaving(false);
    }
  };

  const saveForm = async (status, successMessage) => {
    const isPreview = !!savedLog && !savedLog._id;
    if (!currentFormId && !isPreview && !isAdmin) return;
    if (!selectedChild.id) {
      alert("Please select a child.");
      return;
    }
    if (isAdmin && !isValidMonth(monthYear)) {
      alert("Please choose the month and year for this Medication Log.");
      return;
    }
    try {
      // A preview is started first, then saved like any existing log -
      // unless someone else started it meanwhile: this form's copy is then
      // out of date (their signatures or setup would be overwritten), so
      // show theirs and let the user review it first.
      let targetId = currentFormId;
      if (!targetId && isPreview) {
        const started = await startPreview();
        if (!started.startedNow) {
          loadLog(started.log);
          setLogNotice("");
          alert(
            "Someone else started this month's Medication Log while you had it open. It has been reloaded with their changes - please review it and save again."
          );
          return;
        }
        targetId = started.log._id;
      }
      const payload = buildPayload(status, !targetId);
      const { data } = targetId
        ? await axios.put(`/api/medication/${targetId}`, payload)
        : await axios.post("/api/medication", payload);
      loadLog(data);
      setNeedsSetup(false);
      alert(successMessage);
    } catch (err) {
      console.error("Save error:", err);
      alert(err?.response?.data?.error || "Failed to save the Medication Log.");
    }
  };

  const handleFinishLater = () => saveForm("IN_PROGRESS", "Saved successfully.");
  const handleSubmit = async () => {
    if (!areAllCaregiverSignaturesValid()) {
      alert("Both caregiver signatures must be completed before submission.");
      return;
    }
    await saveForm("COMPLETED", "Form completed successfully.");
  };

  // ---------------------------------------------------------------------
  // Dose entries
  // ---------------------------------------------------------------------

  const recordMeds = recordMedsFrom(savedLog);
  const logMonth = savedLog?.monthYear || monthYear;

  const canChangeDose = (dose) => {
    if (!dose || !doseHasEntry(dose) || lockedForStaff) return false;
    if (isAdmin) return true;
    return (
      !!dose.loggedBy &&
      dose.loggedBy === effectiveUserObj?.email &&
      !!dose.loggedAt &&
      Date.now() - new Date(dose.loggedAt).getTime() <= CORRECTION_WINDOW_MS
    );
  };

  const lateCount = recordMeds.reduce(
    (sum, med) =>
      sum +
      (med.logTable?.days || []).reduce(
        (s, day) => s + (day.doses || []).filter((d) => d?.late).length,
        0
      ),
    0
  );

  const selectedClient = clients.find((c) => c._id === selectedChild.id);
  const childAge = ageInYears(selectedClient?.childMeta_dob);
  const isUnderFive = childAge !== null && childAge < 5;

  const formatIncidentOption = (report) => {
    const when = report.dateOfIncident || (report.createDate ? new Date(report.createDate).toLocaleDateString() : "");
    return [when, report.time_of_incident, report.nature_of_incident].filter(Boolean).join(" - ") || report._id;
  };

  const renderIncidentOptions = (selectedId) => (
    <>
      <option value="">
        {incidentReports.length ? "No linked incident report" : "No incident reports for this child"}
      </option>
      {selectedId && !incidentReports.some((r) => r._id === selectedId) && (
        <option value={selectedId}>Incident report {selectedId}</option>
      )}
      {incidentReports.map((r) => (
        <option key={r._id} value={r._id}>Incident report: {formatIncidentOption(r)}</option>
      ))}
    </>
  );

  const showRecord = !!savedLog;

  return (
    <Container className="formComp">
      <Title>General Residential Operation (GRO)</Title>
      <Subtitle>Medication Log</Subtitle>
      <DescriptionBox>
        <Description>
          Standard 748.3151 - One Log per medication or supplement is required.
          <br />
          <br />
          ** A cumulative record of all prescriptions administered,
          non-prescription medications, or supplements for children under 5
          must be kept together in the child's record and updated within 2
          hours of medication administration.
        </Description>
      </DescriptionBox>

      <FormSection>
        <FormRow>
          <Label>Child Name:</Label>
          <Select
            value={selectedChild.id}
            disabled={openedFromReport}
            onChange={(e) => {
              const child = clients.find((c) => c._id === e.target.value);
              setSelectedChild({ id: child?._id || "", name: clientName(child) });
            }}
          >
            <option value="">Select a child</option>
            {selectedChild.id && !clients.some((c) => c._id === selectedChild.id) && (
              <option value={selectedChild.id}>{selectedChild.name} (inactive)</option>
            )}
            {clients.map((client) => (
              <option key={client._id} value={client._id}>{clientName(client)}</option>
            ))}
          </Select>
        </FormRow>

        <FormRow>
          <Label>Date (Month & Year):</Label>
          <Input
            type="month"
            value={monthYear}
            // Fixed for a log opened from Reports - except an older log saved
            // without a month, which an administrator needs to be able to set.
            disabled={openedFromReport && !(isAdmin && !isValidMonth(savedLog?.monthYear))}
            onChange={(e) => setMonthYear(e.target.value)}
          />
        </FormRow>

        {loadingLog && <InfoBox>Loading the Medication Log…</InfoBox>}

        {isUnderFive && (
          <WarningBox role="note">
            <strong>{selectedChild.name} is under 5.</strong> Every prescription, non-prescription
            medication and supplement given must be recorded here within 2 hours of giving it.
          </WarningBox>
        )}

        {logNotice && <InfoBox>{logNotice}</InfoBox>}

        {needsSetup && !loadingLog && (
          isAdmin ? (
            <InfoBox>
              {selectedChild.name} doesn't have a Medication Log yet. Fill in the information and
              medications below and click <strong>Save</strong> - staff can then log doses without
              re-entering it.
            </InfoBox>
          ) : (
            <WarningBox>
              {selectedChild.name} doesn't have a Medication Log set up yet. An administrator needs
              to enter the medication information before doses can be logged.
            </WarningBox>
          )
        )}

        {lockedForStaff && (
          <InfoBox>This Medication Log has been approved and can only be changed by an administrator.</InfoBox>
        )}

        {(savedLog || (needsSetup && isAdmin)) && (
          <>
            <SectionTitle>
              Medication Information
              {!isAdmin && <SectionHint> (entered by an administrator)</SectionHint>}
            </SectionTitle>

            <FormRow>
              <Label>Unit:</Label>
              <Input type="text" value={unit} disabled={!canEditSetup} onChange={(e) => setUnit(e.target.value)} />
            </FormRow>

            <FormRow>
              <Label>Drug or Supplement Allergies or Contraindications:</Label>
              <Input type="text" value={allergiesOrContraindications} disabled={!canEditSetup} onChange={(e) => setAllergiesOrContraindications(e.target.value)} />
            </FormRow>

            <FormRow>
              <Label>Child's Refusal (List * in the time box as applicable):</Label>
              <Input type="text" value={childRefusal} disabled={!canEditSetup} onChange={(e) => setChildRefusal(e.target.value)} />
            </FormRow>

            <FormRow>
              <Label>Prescriber Name (if applicable):</Label>
              <Input type="text" value={prescriberName} disabled={!canEditSetup} onChange={(e) => setPrescriberName(e.target.value)} />
            </FormRow>

            <FormRow>
              <Label>Prescriber Area Code and Phone No.:</Label>
              <Input type="text" value={prescriberPhone} disabled={!canEditSetup} onChange={(e) => setPrescriberPhone(e.target.value)} />
            </FormRow>

            <FormRow>
              <Label>Pharmacy (if applicable):</Label>
              <Input type="text" value={pharmacyName} disabled={!canEditSetup} onChange={(e) => setPharmacyName(e.target.value)} />
            </FormRow>

            <FormRow>
              <Label>Pharmacy Area Code and Phone No.:</Label>
              <Input type="text" placeholder="e.g. (123) 456-7890" value={pharmacyPhone} disabled={!canEditSetup} onChange={(e) => setPharmacyPhone(e.target.value)} />
            </FormRow>

            {canEditSetup && (
              <FormRow>
                <Label>Name of Medication or Supplement:</Label>
                <MultiSelectContainer>
                  <SelectedValues>
                    {medications.length === 0 && <Placeholder>Select medications...</Placeholder>}
                    {medications.map((med) => (
                      <Tag key={med.id}>
                        {med.name || "—"}
                        {!medHasLoggedDoses(med) && (
                          <RemoveTag onClick={() => removeMedicationById(med.id)}>×</RemoveTag>
                        )}
                      </Tag>
                    ))}
                  </SelectedValues>
                  <Select
                    value=""
                    onChange={(e) => addMedicationByName(e.target.value)}
                  >
                    <option value="">Select medication...</option>
                    {medicationOptions.map((opt) => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </Select>
                  <CustomAddContainer>
                    <Input
                      type="text"
                      placeholder="Add custom medication..."
                      value={customMedication}
                      onChange={(e) => setCustomMedication(e.target.value)}
                    />
                    <AddButton
                      type="button"
                      onClick={() => {
                        if (!customMedication.trim()) return;
                        addMedicationByName(customMedication.trim());
                        setCustomMedication("");
                      }}
                    >
                      Add
                    </AddButton>
                  </CustomAddContainer>
                </MultiSelectContainer>
              </FormRow>
            )}

            {medications.map((med, medIndex) => (
              <MedicationCard key={med.id}>
                <MedHeader onClick={() => setExpanded((prev) => ({ ...prev, [med.id]: !prev[med.id] }))}>
                  <h4>
                    {med.name || `Medication ${medIndex + 1}`}
                    {med.discontinued && <DiscontinuedBadge>Discontinued</DiscontinuedBadge>}
                  </h4>
                  <Toggle>{expanded[med.id] ? "▾" : "▸"}</Toggle>
                </MedHeader>

                {expanded[med.id] && (
                  <MedBody>
                    <FormRow>
                      <Label>Strength:</Label>
                      <Input type="text" value={med.strength} disabled={!canEditSetup} onChange={(e) => updateMedicationField(medIndex, "strength", e.target.value)} />
                    </FormRow>

                    <FormRow>
                      <Label>Dosage:</Label>
                      <Input type="text" value={med.dosage} disabled={!canEditSetup} onChange={(e) => updateMedicationField(medIndex, "dosage", e.target.value)} />
                    </FormRow>

                    <FormRow>
                      <Label>Frequency:</Label>
                      <RadioGroup>
                        {[...FREQUENCIES, "Other"].map((option) => (
                          <RadioLabel key={option}>
                            <RadioInput
                              type="radio"
                              name={`frequency-${med.id}`}
                              value={option}
                              checked={med.frequency === option}
                              disabled={!canEditSetup}
                              onChange={(e) => updateMedicationField(medIndex, "frequency", e.target.value)}
                            />
                            {option === "Other" ? "Other:" : option}
                            {option === "Other" && med.frequency === "Other" && (
                              <OtherInput
                                type="text"
                                placeholder="Specify..."
                                value={med.otherFrequency || ""}
                                disabled={!canEditSetup}
                                onChange={(e) => updateMedicationField(medIndex, "otherFrequency", e.target.value)}
                              />
                            )}
                          </RadioLabel>
                        ))}
                      </RadioGroup>
                    </FormRow>

                    <FormRow>
                      <Label>Reason for Prescribed Medication:</Label>
                      <TextArea rows="3" placeholder={canEditSetup ? "Enter reason here..." : ""} value={med.reasonPrescribed || ""} disabled={!canEditSetup} onChange={(e) => updateMedicationField(medIndex, "reasonPrescribed", e.target.value)} />
                    </FormRow>

                    <FormRow>
                      <Label>Reason(s) for PRN and Nonprescription Medication including specific symptoms, conditions or injury of the child:</Label>
                      <TextArea rows="4" placeholder={canEditSetup ? "Enter details here..." : ""} value={med.prnReasonDetails || ""} disabled={!canEditSetup} onChange={(e) => updateMedicationField(medIndex, "prnReasonDetails", e.target.value)} />
                    </FormRow>

                    {canEditSetup && (
                      <div className="hide-on-print" style={{ display: "flex", gap: 16, alignItems: "center", marginTop: 8 }}>
                        <RadioLabel>
                          <input
                            type="checkbox"
                            checked={!!med.discontinued}
                            onChange={(e) => updateMedicationField(medIndex, "discontinued", e.target.checked)}
                          />
                          Discontinued (staff can no longer log doses; not carried into next month)
                        </RadioLabel>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-danger"
                          disabled={medHasLoggedDoses(med)}
                          title={medHasLoggedDoses(med) ? "Doses have been logged for this medication, so it can't be removed. Mark it discontinued instead." : ""}
                          onClick={() => removeMedicationById(med.id)}
                        >
                          Remove Medication
                        </button>
                      </div>
                    )}
                  </MedBody>
                )}
              </MedicationCard>
            ))}

            {!medications.length && !canEditSetup && (
              <InfoBox>No medications have been added to this log yet.</InfoBox>
            )}
          </>
        )}

        {showRecord && !lockedForStaff && (
          <LogDosePanel
            // A fresh panel (date, medication) for each child/month -
            // otherwise switching month would keep the previous month's
            // date. Not keyed by _id: a preview gets one when its first dose
            // starts it, and remounting then would drop the confirmation.
            key={`${selectedChild.id}-${savedLog.monthYear}`}
            ensureLog={ensureSavedLog}
            log={savedLog}
            homeId={homeId}
            renderIncidentOptions={renderIncidentOptions}
            onSaved={loadLogRecordOnly}
          />
        )}
        {canEditSetup && needsSetup && !savedLog && (
          <InfoBox>Save the medication information first - then doses can be logged here.</InfoBox>
        )}

        {showRecord && (
          <>
            <SectionTitle>Cumulative Record - {monthLabel(logMonth)}</SectionTitle>
            {lateCount > 0 && (
              <WarningBox>
                {lateCount} dose entr{lateCount === 1 ? "y was" : "ies were"} recorded more than 2 hours
                after the medication was given. Late entries are highlighted below.
              </WarningBox>
            )}
            <Legend>
              <span><LegendSwatch $late /> Logged more than 2 hours after it was given</span>
              <span><strong>*</strong> Child refused</span>
            </Legend>
            {recordMeds.map((med, medIndex) => (
              <RecordCard key={medKey(med) || medIndex}>
                <h5>
                  {med.name || `Medication ${medIndex + 1}`}
                  {med.discontinued && <DiscontinuedBadge>Discontinued</DiscontinuedBadge>}
                  <RecordMeta>
                    {[med.strength, med.dosage, med.frequency === "Other" ? med.otherFrequency || "Other" : med.frequency]
                      .filter(Boolean)
                      .join(" · ")}
                  </RecordMeta>
                </h5>
                <DoseGrid med={med} />
                <DoseEntries
                  med={med}
                  log={savedLog}
                  homeId={homeId}
                  canChangeDose={canChangeDose}
                  renderIncidentOptions={renderIncidentOptions}
                  onSaved={loadLogRecordOnly}
                />
              </RecordCard>
            ))}
            {!recordMeds.length && <InfoBox>No medications on this log yet.</InfoBox>}
          </>
        )}

        {(savedLog || (needsSetup && isAdmin)) && (
          <>
            <Section>
              <h4>Caregiver Information</h4>
              {[effectiveUserObj, secondaryUserObj].map((user, i) => {
                const displayName =
                  savedLog?.caregivers?.[i]?.name ||
                  caregiverNames[i] ||
                  (user ? `${user.firstName || ""} ${user.lastName || ""}`.trim() : "");
                const sigExists = !!(
                  signatures[i] &&
                  ((typeof signatures[i] === "string" && signatures[i].startsWith("data:")) ||
                    (Array.isArray(signatures[i]) && signatures[i].length > 0))
                );
                const canSet = loggedInUserMatchesSlot(i) && !lockedForStaff;

                return (
                  <CaregiverRow key={i}>
                    <label>Printed Name of Caregiver:</label>
                    <input type="text" value={displayName} readOnly />

                    <label>Signature of Caregiver:</label>
                    <div>
                      <ReactSignatureCanvas
                        ref={(el) => (sigRefs.current[i] = el)}
                        penColor="black"
                        canvasProps={{
                          width: 300,
                          height: 80,
                          className: "sigCanvas",
                          style: { border: "1px solid #ccc", borderRadius: "4px", backgroundColor: "#fff" },
                        }}
                      />
                      <div className="hide-on-print" style={{ marginTop: "8px", display: "flex", gap: "8px" }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-primary"
                          onClick={() => handleSetSignature(i)}
                          disabled={!canSet || sigExists}
                          title={!canSet
                            ? "You cannot set this caregiver's signature"
                            : sigExists
                              ? "Signature already set"
                              : "Set signature from your profile"}
                        >
                          Set Signature
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-danger"
                          onClick={() => handleClearSignature(i)}
                          disabled={!sigExists || lockedForStaff}
                          title={!sigExists ? "No signature to clear" : "Clear signature"}
                        >
                          Clear
                        </button>
                      </div>
                    </div>

                    <label>Date:</label>
                    <input type="date" value={sigDates[i] || today} readOnly />

                    <label>Initials:</label>
                    <input
                      type="text"
                      value={initials[i] || (user?.firstName && user?.lastName ? `${user.firstName[0]}${user.lastName[0]}` : "")}
                      readOnly
                    />

                    <label>Title:</label>
                    <input type="text" value={titles[i] || user?.jobTitle || ""} readOnly style={{ backgroundColor: "#f9f9f9" }} />
                  </CaregiverRow>
                );
              })}
            </Section>
            {!lockedForStaff && (
              <div className="d-flex justify-content-between hide-on-print" style={{ marginTop: "30px", width: "650px", maxWidth: "100%" }}>
                <button type="button" className="lightBtn" style={{ width: "48%" }} disabled={isSaving} onClick={() => runOneSave(handleFinishLater)}>
                  {isAdmin ? "Save" : "Finish Later"}
                </button>
                <button type="button" className="darkBtn" style={{ width: "48%" }} disabled={isSaving} onClick={() => runOneSave(handleSubmit)}>
                  Submit
                </button>
              </div>
            )}
          </>
        )}
      </FormSection>
    </Container>
  );

  // A dose save returns the whole log; take its record (doses) without
  // touching unsaved setup edits an administrator may have open.
  function loadLogRecordOnly(log) {
    setSavedLog(log);
    setCurrentFormId(log?._id || null);
  }
};

// The month's grid for one medication (read-only): a column per day, and
// for each dose slot its time (or * if refused), amount remaining, initials
// and any medication error. Late entries are highlighted.
const DoseGrid = ({ med }) => {
  const days = med.logTable?.days || [];
  const rows = Math.max(getDoseCount(med.frequency), ...days.map((d) => (d.doses || []).length), 0);
  if (!days.length) return null;
  if (rows === 0) {
    return <InfoBox>No doses logged yet this month.</InfoBox>;
  }
  const lateTitle = (dose) =>
    dose?.late
      ? `Logged ${formatDateTime(dose.loggedAt)} by ${dose.loggedByName || dose.loggedBy || "staff"} - more than 2 hours after it was given`
      : dose?.loggedAt
        ? `Logged ${formatDateTime(dose.loggedAt)} by ${dose.loggedByName || dose.loggedBy}`
        : "";
  const timeText = (dose) =>
    !dose || !doseHasEntry(dose) ? "" : dose.refused ? `*${dose.time ? ` ${dose.time}` : ""}` : dose.time;

  return (
    <LogSection>
      <LogTable>
        <thead>
          <tr>
            <th>Date</th>
            {days.map((d) => (
              <th key={d.day}>{d.day}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, doseIndex) => (
            <React.Fragment key={doseIndex}>
              <tr>
                <td>Time {doseIndex + 1}</td>
                {days.map((d) => {
                  const dose = d.doses?.[doseIndex];
                  return (
                    <GridCell key={d.day} $late={!!dose?.late} title={lateTitle(dose)}>
                      {timeText(dose)}
                    </GridCell>
                  );
                })}
              </tr>
              <tr>
                <td>Amount Remaining</td>
                {days.map((d) => (
                  <GridCell key={d.day}>{d.doses?.[doseIndex]?.amountRemaining || ""}</GridCell>
                ))}
              </tr>
              <tr>
                <td>Initials</td>
                {days.map((d) => (
                  <GridCell key={d.day}>{d.doses?.[doseIndex]?.initials || ""}</GridCell>
                ))}
              </tr>
              <tr>
                <td>Error</td>
                {days.map((d) => {
                  const dose = d.doses?.[doseIndex];
                  return (
                    <GridCell key={d.day} $error={!!dose?.errorType} title={dose?.errorType ? errorType(dose.errorType).label : ""}>
                      {dose?.errorType ? errorType(dose.errorType).short : ""}
                    </GridCell>
                  );
                })}
              </tr>
            </React.Fragment>
          ))}
        </tbody>
      </LogTable>
    </LogSection>
  );
};

// Quick entry for one dose: pick the medication, and the day/time default
// to now. Initials, who logged it and when are recorded by the server.
const LogDosePanel = ({ log, homeId, ensureLog, renderIncidentOptions, onSaved }) => {
  const monthYear = log?.monthYear || "";
  const activeMeds = (log?.medications || []).filter((m) => !m.discontinued);
  const todayStr = localDateString(new Date());
  const monthStart = isValidMonth(monthYear) ? `${monthYear}-01` : "";
  const monthEnd = isValidMonth(monthYear) ? `${monthYear}-${pad2(daysInMonth(monthYear))}` : "";
  const maxDate = monthEnd && monthEnd < todayStr ? monthEnd : todayStr;
  const defaultDate = todayStr.startsWith(monthYear) ? todayStr : monthEnd;

  const [medicationId, setMedicationId] = useState("");
  const [date, setDate] = useState(defaultDate);
  const [time, setTime] = useState(nowTime());
  const [amountRemaining, setAmountRemaining] = useState("");
  const [refused, setRefused] = useState(false);
  const [errorTypeValue, setErrorTypeValue] = useState("");
  const [linkedIncidentReportId, setLinkedIncidentReportId] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    if (activeMeds.length === 1) setMedicationId(medKey(activeMeds[0]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log?._id, activeMeds.length]);

  if (!isValidMonth(monthYear)) {
    return <WarningBox>This log has no month set. An administrator needs to set the month before doses can be logged.</WarningBox>;
  }
  if (monthStart > todayStr) {
    return <InfoBox>Doses can be logged here once {monthLabel(monthYear)} begins.</InfoBox>;
  }
  if (!activeMeds.length) {
    return (
      <InfoBox>
        There are no active medications on this log. An administrator needs to add the medication
        information before doses can be logged.
      </InfoBox>
    );
  }

  const med = activeMeds.find((m) => medKey(m) === medicationId);
  const dayNumber = date && date.startsWith(monthYear) ? Number(date.slice(8, 10)) : null;
  const scheduled = med ? getDoseCount(med.frequency) : 0;
  const loggedThatDay = med && dayNumber
    ? ((med.logTable?.days || []).find((d) => Number(d.day) === dayNumber)?.doses || []).filter(doseHasEntry).length
    : 0;
  const allScheduledLogged = scheduled > 0 && loggedThatDay >= scheduled;
  const givenAt = dayNumber ? administeredDate(monthYear, dayNumber, time) : null;
  const inFuture = givenAt && givenAt.getTime() > Date.now() + 5 * 60 * 1000;
  const willBeLate = givenAt && !inFuture && Date.now() - givenAt.getTime() > LATE_AFTER_MS;

  const submit = async (e) => {
    e.preventDefault();
    setMessage(null);
    if (!med) return setMessage({ type: "error", text: "Please choose the medication." });
    if (!dayNumber) return setMessage({ type: "error", text: `Please choose a date in ${monthLabel(monthYear)}.` });
    if (!givenAt) return setMessage({ type: "error", text: "Please enter the time the dose was given." });
    if (!refused && !amountRemaining.trim()) {
      return setMessage({ type: "error", text: "Please enter the amount remaining." });
    }
    setSaving(true);
    try {
      // Starts this month's log first if it's still a preview.
      const target = await ensureLog();
      const { data } = await axios.post(`/api/medication/${homeId}/${target._id}/doses`, {
        medicationId: medKey(med),
        day: dayNumber,
        time,
        amountRemaining: amountRemaining.trim(),
        refused,
        errorType: errorTypeValue || undefined,
        linkedIncidentReportId: errorTypeValue && linkedIncidentReportId ? linkedIncidentReportId : undefined,
        tzOffsetMinutes: givenAt.getTimezoneOffset(),
      });
      onSaved(data);
      setMessage({
        type: willBeLate ? "warning" : "success",
        text: `Logged ${med.name}${refused ? " (refused)" : ""} for ${new Date(givenAt).toLocaleDateString()} at ${time}.${
          willBeLate ? " It was logged more than 2 hours after it was given, so it's flagged as a late entry." : ""
        }`,
      });
      setAmountRemaining("");
      setRefused(false);
      setErrorTypeValue("");
      setLinkedIncidentReportId("");
      setTime(nowTime());
    } catch (err) {
      setMessage({ type: "error", text: err?.response?.data?.error || err?.message || "Failed to log the dose." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <DosePanel className="hide-on-print" onSubmit={submit}>
      <SectionTitle style={{ marginTop: 0 }}>Log a Dose</SectionTitle>
      <DosePanelGrid>
        <FormRow>
          <Label htmlFor="dose-med">Medication</Label>
          <Select id="dose-med" value={medicationId} onChange={(e) => setMedicationId(e.target.value)}>
            <option value="">Choose…</option>
            {activeMeds.map((m) => (
              <option key={medKey(m)} value={medKey(m)}>
                {[m.name, m.strength, m.dosage].filter(Boolean).join(" - ")}
              </option>
            ))}
          </Select>
        </FormRow>
        <FormRow>
          <Label htmlFor="dose-date">Date given</Label>
          <Input id="dose-date" type="date" value={date} min={monthStart} max={maxDate} onChange={(e) => setDate(e.target.value)} />
        </FormRow>
        <FormRow>
          <Label htmlFor="dose-time">Time given</Label>
          <Input id="dose-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </FormRow>
        <FormRow>
          <Label htmlFor="dose-amount">Amount remaining</Label>
          <Input id="dose-amount" type="text" value={amountRemaining} disabled={refused} placeholder={refused ? "n/a" : "e.g. 27"} onChange={(e) => setAmountRemaining(e.target.value)} />
        </FormRow>
      </DosePanelGrid>

      <DosePanelGrid>
        <RadioLabel>
          <input type="checkbox" checked={refused} onChange={(e) => setRefused(e.target.checked)} />
          Child refused this dose
        </RadioLabel>
        <FormRow>
          <Label htmlFor="dose-error">Medication error (if any)</Label>
          <Select id="dose-error" value={errorTypeValue} onChange={(e) => setErrorTypeValue(e.target.value)}>
            <option value="">No error</option>
            {MEDICATION_ERROR_TYPES.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </Select>
        </FormRow>
        {errorTypeValue && (
          <FormRow>
            <Label htmlFor="dose-incident">Linked incident report</Label>
            <Select id="dose-incident" value={linkedIncidentReportId} onChange={(e) => setLinkedIncidentReportId(e.target.value)}>
              {renderIncidentOptions(linkedIncidentReportId)}
            </Select>
          </FormRow>
        )}
      </DosePanelGrid>

      {med && scheduled > 0 && dayNumber && (
        <Hint>
          {allScheduledLogged
            ? `All ${scheduled} scheduled dose${scheduled === 1 ? "" : "s"} for this day ${scheduled === 1 ? "has" : "have"} been logged. To fix one, use Edit on that entry below.`
            : `This will be dose ${loggedThatDay + 1} of ${scheduled} for this day.`}
        </Hint>
      )}
      {inFuture && <Hint $warn>That time hasn't happened yet.</Hint>}
      {willBeLate && (
        <Hint $warn>This is more than 2 hours after the dose was given - it will be recorded as a late entry.</Hint>
      )}
      {message && <PanelMessage $type={message.type} role="status">{message.text}</PanelMessage>}

      <button type="submit" className="darkBtn" style={{ marginTop: 10, width: 200 }} disabled={saving || allScheduledLogged || inFuture}>
        {saving ? "Saving…" : "Log Dose"}
      </button>
    </DosePanel>
  );
};

// Every recorded dose for one medication, with who logged it and when.
// Entries can be corrected by their logger within 2 hours, or by an
// administrator.
const DoseEntries = ({ med, log, homeId, canChangeDose, renderIncidentOptions, onSaved }) => {
  const [editing, setEditing] = useState(null); // "day:index"
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);

  const entries = (med.logTable?.days || []).flatMap((day) =>
    (day.doses || [])
      .map((dose, doseIndex) => ({ day: Number(day.day), dose, doseIndex }))
      .filter(({ dose }) => doseHasEntry(dose))
  );
  if (!entries.length) return null;

  // `expected` identifies the entry as shown here, so the server changes
  // that entry even if others on the day have shifted since this loaded (and
  // refuses if it's been changed or removed meanwhile).
  const send = async (dose, body) => {
    setBusy(true);
    try {
      const { data } = await axios.put(`/api/medication/${homeId}/${log._id}/doses`, {
        medicationId: medKey(med),
        expected: {
          loggedAt: dose.loggedAt || undefined,
          loggedBy: dose.loggedBy || undefined,
          time: dose.time || "",
          initials: dose.initials || "",
          amountRemaining: dose.amountRemaining || "",
        },
        ...body,
      });
      onSaved(data);
      setEditing(null);
    } catch (err) {
      alert(err?.response?.data?.error || "Failed to update the entry.");
    } finally {
      setBusy(false);
    }
  };

  const startEdit = ({ day, dose, doseIndex }) => {
    setEditing(`${day}:${doseIndex}`);
    setDraft({
      time: /^\d{2}:\d{2}$/.test(dose.time || "") ? dose.time : "",
      amountRemaining: dose.amountRemaining || "",
      refused: !!dose.refused,
      errorType: dose.errorType || "",
      linkedIncidentReportId: dose.linkedIncidentReportId || "",
    });
  };

  const saveEdit = ({ day, dose, doseIndex }) => {
    const givenAt = administeredDate(log.monthYear, day, draft.time);
    if (!givenAt) {
      alert("Please enter the time the dose was given.");
      return;
    }
    send(dose, {
      day,
      doseIndex,
      time: draft.time,
      amountRemaining: draft.amountRemaining,
      refused: draft.refused,
      errorType: draft.errorType || undefined,
      linkedIncidentReportId: draft.errorType && draft.linkedIncidentReportId ? draft.linkedIncidentReportId : undefined,
      tzOffsetMinutes: givenAt.getTimezoneOffset(),
    });
  };

  const remove = ({ day, dose, doseIndex }) => {
    if (!window.confirm("Remove this dose entry? This can't be undone.")) return;
    send(dose, { day, doseIndex, action: "remove" });
  };

  return (
    <EntriesTable>
      <thead>
        <tr>
          <th>Day</th>
          <th>Time given</th>
          <th>Amount left</th>
          <th>Logged by</th>
          <th>Logged at</th>
          <th>Notes</th>
          <th className="hide-on-print" />
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => {
          const { day, dose, doseIndex } = entry;
          const key = `${day}:${doseIndex}`;
          const isEditing = editing === key;
          const notes = [
            dose.late && <LateBadge key="late">Late entry</LateBadge>,
            dose.refused && <span key="ref">Refused</span>,
            dose.errorType && <ErrorBadge key="err">{errorType(dose.errorType).label}</ErrorBadge>,
            dose.linkedIncidentReportId && <span key="ir">Incident report linked</span>,
            dose.correctedAt && (
              <span key="cor" title={`Corrected ${formatDateTime(dose.correctedAt)}`}>
                Corrected by {dose.correctedByName || dose.correctedBy}
              </span>
            ),
          ].filter(Boolean);

          if (isEditing) {
            return (
              <tr key={key}>
                <td>{day}</td>
                <td>
                  <Input type="time" value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value })} />
                </td>
                <td>
                  <Input type="text" value={draft.amountRemaining} disabled={draft.refused} onChange={(e) => setDraft({ ...draft, amountRemaining: e.target.value })} />
                </td>
                <td colSpan={2}>
                  <RadioLabel>
                    <input type="checkbox" checked={draft.refused} onChange={(e) => setDraft({ ...draft, refused: e.target.checked })} />
                    Refused
                  </RadioLabel>
                </td>
                <td>
                  <select className="form-control form-control-sm" aria-label="Medication error" value={draft.errorType} onChange={(e) => setDraft({ ...draft, errorType: e.target.value })}>
                    <option value="">No error</option>
                    {MEDICATION_ERROR_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </select>
                  {draft.errorType && (
                    <select className="form-control form-control-sm mt-1" aria-label="Linked incident report" value={draft.linkedIncidentReportId} onChange={(e) => setDraft({ ...draft, linkedIncidentReportId: e.target.value })}>
                      {renderIncidentOptions(draft.linkedIncidentReportId)}
                    </select>
                  )}
                </td>
                <td className="hide-on-print" style={{ whiteSpace: "nowrap" }}>
                  <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => saveEdit(entry)}>Save</button>{" "}
                  <button type="button" className="btn btn-sm btn-light" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
                </td>
              </tr>
            );
          }

          return (
            <EntryRow key={key} $late={!!dose.late}>
              <td>{day}</td>
              <td>{dose.refused ? `* ${dose.time || ""}` : dose.time}</td>
              <td>{dose.amountRemaining}</td>
              <td>{dose.loggedByName || dose.initials || ""}</td>
              <td>{formatDateTime(dose.loggedAt)}</td>
              <td><NotesCell>{notes}</NotesCell></td>
              <td className="hide-on-print" style={{ whiteSpace: "nowrap" }}>
                {canChangeDose(dose) && (
                  <>
                    <button type="button" className="btn btn-sm btn-link" disabled={busy} onClick={() => startEdit(entry)}>Edit</button>
                    <button type="button" className="btn btn-sm btn-link text-danger" disabled={busy} onClick={() => remove(entry)}>Remove</button>
                  </>
                )}
              </td>
            </EntryRow>
          );
        })}
      </tbody>
    </EntriesTable>
  );
};

export default MedicationLog;

const Container = styled.div`
  max-width: 900px;
  padding: 30px;
  font-family: "Arial", sans-serif;
`;

const Title = styled.h1`
  font-size: 1.8rem;
  text-align: center;
  margin-bottom: 10px;
`;

const Subtitle = styled.h2`
  font-size: 1.5rem;
  text-align: center;
  margin-bottom: 20px;
  color: #444;
`;

const DescriptionBox = styled.div`
  border: 2px solid #ccc;
  border-radius: 6px;
  padding: 20px;
  margin-bottom: 40px;
  background-color: #f9f9f9;
`;

const Description = styled.p`
  font-size: 1rem;
  line-height: 1.5;
  color: #333;
  text-align: center;
`;

const FormSection = styled.div`
  display: flex;
  flex-direction: column;
  gap: 15px;
`;

const FormRow = styled.div`
  display: flex;
  flex-direction: column;
`;

const Label = styled.label`
  font-weight: bold;
  margin-bottom: 5px;
`;

const SectionTitle = styled.h4`
  margin: 20px 0 0;
`;

const SectionHint = styled.span`
  font-size: 0.9rem;
  font-weight: normal;
  color: #666;
`;

const Input = styled.input`
  padding: 8px 10px;
  border: 1px solid #ccc;
  border-radius: 4px;
  font-size: 1rem;

  &:focus {
    outline: none;
    border-color: #007bff;
  }

  &:disabled {
    background: #f4f4f4;
    color: #333;
  }
`;

const RadioGroup = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 15px;
  margin-top: 8px;
`;

const RadioLabel = styled.label`
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: normal;
  margin: 0;
`;

const RadioInput = styled.input`
  accent-color: #007bff;
`;

const OtherInput = styled.input`
  margin-left: 8px;
  padding: 6px 8px;
  border: 1px solid #ccc;
  border-radius: 4px;
  font-size: 1rem;
`;

const TextArea = styled.textarea`
  padding: 10px;
  border: 1px solid #ccc;
  border-radius: 4px;
  font-size: 1rem;
  resize: vertical;
  min-height: 70px;

  &:focus {
    outline: none;
    border-color: #007bff;
  }

  &:disabled {
    background: #f4f4f4;
    color: #333;
  }
`;

const LogSection = styled.div`
  margin-top: 12px;
  overflow-x: auto;
`;

const LogTable = styled.table`
  width: 100%;
  border-collapse: collapse;
  text-align: center;
  font-size: 0.75rem;
  margin-bottom: 12px;

  th,
  td {
    border: 1px solid #ccc;
    padding: 3px;
    min-width: 28px;
  }

  th {
    background-color: #f2f2f2;
    font-weight: bold;
  }

  td:first-child {
    width: 120px;
    min-width: 120px;
    font-weight: bold;
    background-color: #fafafa;
    text-align: left;
  }
`;

const GridCell = styled.td`
  white-space: nowrap;
  background: ${(p) => (p.$late ? "#fff3cd" : p.$error ? "#fdecea" : "transparent")};
  ${(p) => (p.$late ? "outline: 2px solid #e0a800; outline-offset: -2px;" : "")}
`;

const CaregiverRow = styled.div`
  display: grid;
  grid-template-columns: 220px 1fr;
  gap: 0.5rem 1rem;
  margin-top: 1rem;

  input {
    padding: 4px;
  }
`;

const Section = styled.div`
  margin-top: 1.5rem;
`;

const Select = styled.select`
  width: 100%;
  padding: 8px 10px;
  border-radius: 4px;
  border: 1px solid #ccc;
  font-size: 1rem;

  &:focus {
    outline: none;
    border-color: #007bff;
  }
`;

const MultiSelectContainer = styled.div`
  width: 100%;
  display: flex;
  flex-direction: column;
`;

const SelectedValues = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 40px;
  padding: 8px;
  border: 1px solid #ccc;
  border-radius: 6px;
  background: #fff;
`;

const Tag = styled.div`
  background: #e1eaff;
  padding: 4px 10px;
  border-radius: 4px;
  display: flex;
  align-items: center;
`;

const RemoveTag = styled.span`
  margin-left: 8px;
  cursor: pointer;
  font-weight: bold;
`;

const Placeholder = styled.span`
  color: #aaa;
`;

const MedicationCard = styled.div`
  border: 1px solid #ddd;
  border-radius: 8px;
  margin-bottom: 12px;
  overflow: hidden;
`;

const MedHeader = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: #f3f6fb;
  cursor: pointer;

  h4 {
    margin: 0;
  }
`;

const Toggle = styled.div`
  font-size: 18px;
`;

const MedBody = styled.div`
  padding: 12px;
  background: #fff;
`;

const CustomAddContainer = styled.div`
  display: flex;
  gap: 10px;
  margin-top: 8px;
`;

const AddButton = styled.button`
  padding: 8px 12px;
  background: #4a9;
  color: white;
  border-radius: 6px;
  border: none;
  cursor: pointer;

  &:hover {
    background: #3a8;
  }
`;

const InfoBox = styled.div`
  padding: 10px 14px;
  border: 1px solid #b8daff;
  border-radius: 6px;
  background: #eef6ff;
  color: #1f3b57;
`;

const WarningBox = styled.div`
  padding: 10px 14px;
  border: 1px solid #f0c36d;
  border-radius: 6px;
  background: #fff8e6;
  color: #5c4400;
`;

const DiscontinuedBadge = styled.span`
  margin-left: 10px;
  padding: 1px 8px;
  border-radius: 10px;
  background: #e2e3e5;
  color: #383d41;
  font-size: 0.75rem;
  font-weight: normal;
  vertical-align: middle;
`;

const DosePanel = styled.form`
  border: 2px solid #b8daff;
  border-radius: 8px;
  padding: 16px;
  background: #f7fbff;
  margin-top: 10px;
`;

const DosePanelGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 12px;
  align-items: end;
  margin-top: 10px;
`;

const Hint = styled.div`
  margin-top: 8px;
  font-size: 0.9rem;
  color: ${(p) => (p.$warn ? "#8a6100" : "#555")};
`;

const PanelMessage = styled.div`
  margin-top: 10px;
  padding: 8px 12px;
  border-radius: 6px;
  background: ${(p) => (p.$type === "error" ? "#fdecea" : p.$type === "warning" ? "#fff3cd" : "#e8f5e9")};
  color: ${(p) => (p.$type === "error" ? "#8b1e15" : p.$type === "warning" ? "#5c4400" : "#1e5e25")};
`;

const RecordCard = styled.div`
  border: 1px solid #ddd;
  border-radius: 8px;
  padding: 12px;

  h5 {
    margin: 0;
  }
`;

const RecordMeta = styled.span`
  margin-left: 10px;
  font-size: 0.85rem;
  font-weight: normal;
  color: #666;
`;

const Legend = styled.div`
  display: flex;
  gap: 20px;
  font-size: 0.85rem;
  color: #555;
`;

const LegendSwatch = styled.span`
  display: inline-block;
  width: 14px;
  height: 14px;
  vertical-align: middle;
  margin-right: 4px;
  background: #fff3cd;
  border: 2px solid #e0a800;
`;

const EntriesTable = styled.table`
  width: 100%;
  border-collapse: collapse;
  font-size: 0.85rem;

  th,
  td {
    border-bottom: 1px solid #eee;
    padding: 4px 6px;
    text-align: left;
    vertical-align: top;
  }

  th {
    font-weight: bold;
    color: #555;
  }
`;

const EntryRow = styled.tr`
  background: ${(p) => (p.$late ? "#fffaf0" : "transparent")};
`;

const NotesCell = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
`;

const LateBadge = styled.span`
  padding: 0 6px;
  white-space: nowrap;
  border-radius: 8px;
  background: #fff3cd;
  border: 1px solid #e0a800;
  color: #5c4400;
`;

const ErrorBadge = styled.span`
  padding: 0 6px;
  white-space: nowrap;
  border-radius: 8px;
  background: #fdecea;
  border: 1px solid #e0b4b4;
  color: #8b1e15;
`;
