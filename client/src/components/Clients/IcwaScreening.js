import React, { useEffect, useState } from "react";
import Axios from "axios";
import FormAlert from "../Forms/FormAlert";
import FormActionButtons from "../Common/FormActionButtons";
import { canEditFaceSheet } from "../../utils/FaceSheetEditRoles";

// Indian Child Welfare Act (ICWA) Compliance Screening. One per child, kept
// up to date: opened right after a new client's Face Sheet is saved, and
// later from the ICWA button on Manage Clients. Saved through
// routes/api/icwaScreening.js, which checks the same answer lists.

const YES_NO = ["Yes", "No"];
const YES_NO_UNKNOWN = ["Yes", "No", "Unknown"];
const YES_NO_PENDING = ["Yes", "No", "Pending"];

const QUESTIONS = [
  {
    key: "q1",
    text: "Is the child known or believed to be a member of a federally recognized Indian Tribe?",
    options: YES_NO_UNKNOWN,
  },
  {
    key: "q2",
    text: "Is the child known or believed to be eligible for membership in a federally recognized Indian Tribe?",
    options: YES_NO_UNKNOWN,
  },
  {
    key: "q3",
    text: "Is either biological parent known or believed to be a member of a federally recognized Indian Tribe?",
    options: YES_NO_UNKNOWN,
  },
  {
    key: "q4",
    text: "Is there any known or suspected American Indian or Alaska Native ancestry on the child's maternal or paternal side of the family?",
    options: YES_NO_UNKNOWN,
  },
  {
    key: "q5",
    text: "Has the child, parent, relative, DFPS caseworker, attorney, court, or another person indicated that the child may have American Indian or Alaska Native heritage?",
    options: YES_NO_UNKNOWN,
    detailLabel: "If yes, explain",
  },
  {
    key: "q6",
    text: "Has a specific Tribe or tribal affiliation been identified?",
    options: YES_NO_UNKNOWN,
    detailLabel: "If yes, identify the Tribe(s)",
  },
  {
    key: "q7",
    text: "Does the child have a tribal enrollment number, membership card, Certificate of Degree of Indian Blood (CDIB), or other documentation of tribal affiliation?",
    options: YES_NO_UNKNOWN,
    detailLabel: "If yes, describe",
  },
  {
    key: "q8",
    text: "Has DFPS provided information or documentation regarding whether ICWA applies to this child?",
    options: YES_NO_PENDING,
    detailLabel: "If yes, document the information provided",
  },
  {
    key: "q9",
    text: "If American Indian or Alaska Native ancestry is known or suspected, has the child's DFPS caseworker been notified or asked to provide additional ICWA information?",
    options: ["Yes", "No", "Not Applicable"],
  },
  {
    key: "q10",
    text: "If applicable, has information regarding the child's possible tribal membership or eligibility been referred to the appropriate Tribe or responsible DFPS representative for verification?",
    options: ["Yes", "No", "Pending", "Not Applicable"],
    detailLabel: "If known, identify the Tribe",
  },
  {
    key: "q11",
    text: "Is additional information needed from the child's parents, relatives, DFPS, Tribe, court, or another source regarding possible ICWA applicability?",
    options: YES_NO,
    detailLabel: "If yes, identify information needed",
  },
  {
    key: "q12",
    text: "Are there any identified ICWA-related placement requirements, cultural considerations, tribal contacts, family connections, or service needs that should be incorporated into the child's care?",
    options: YES_NO_UNKNOWN,
    detailLabel: "If yes, describe",
  },
  {
    key: "q13",
    text: "Has available documentation concerning the child's ICWA status or tribal affiliation been maintained in the child's record?",
    options: YES_NO_PENDING,
  },
  {
    key: "q14",
    text: "Has any new information regarding the child's American Indian or Alaska Native ancestry or tribal affiliation been received since admission or the previous screening?",
    options: YES_NO,
    detailLabel: "If yes, describe the new information and follow-up needed",
  },
];

const STATUS_OPTIONS = [
  "ICWA applies",
  "ICWA does not apply",
  "ICWA applicability pending/under review",
  "Insufficient information - additional inquiry/follow-up required",
];

const todayLocal = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const emptyAnswers = () => {
  const answers = { dateScreened: todayLocal(), icwaStatus: "", comments: "" };
  QUESTIONS.forEach((q) => {
    answers[q.key] = "";
    if (q.detailLabel) answers[`${q.key}Detail`] = "";
  });
  return answers;
};

const answersFrom = (screening) => {
  const answers = emptyAnswers();
  Object.keys(answers).forEach((key) => {
    if (screening[key] != null) answers[key] = screening[key];
  });
  return answers;
};

// Names of required answers still blank, in form order.
const missingAnswers = (answers) => {
  const missing = [];
  if (!answers.dateScreened) missing.push("Date Screened");
  QUESTIONS.forEach((q, i) => {
    if (!answers[q.key]) missing.push(`Question ${i + 1}`);
  });
  if (!answers.icwaStatus) missing.push("Current ICWA Status");
  return missing;
};

const labelStyle = { fontWeight: "bold" };
// Keep each radio beside its text (the app's global input styles would
// otherwise push it above).
const optionLabelStyle = {
  display: "inline-flex",
  alignItems: "center",
  fontWeight: "normal",
  cursor: "pointer",
};
const radioStyle = { margin: "0 6px 0 0", position: "static", width: "auto" };

const RadioGroup = ({ name, options, value, onChange }) => (
  <div className="d-flex" style={{ flexWrap: "wrap" }}>
    {options.map((option) => (
      <label key={option} className="mr-4" style={optionLabelStyle}>
        <input
          type="radio"
          name={name}
          value={option}
          checked={value === option}
          onChange={() => onChange(option)}
          style={radioStyle}
        />
        {option}
      </label>
    ))}
  </div>
);

function IcwaScreening({ client, userObj, isNewClient, onFinish }) {
  const canEdit = canEditFaceSheet(userObj);
  const [answers, setAnswers] = useState(emptyAnswers);
  const [loadedLastEditDate, setLoadedLastEditDate] = useState(null);
  const [lastEditedByName, setLastEditedByName] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);

  const load = async () => {
    setIsLoading(true);
    setLoadError("");
    try {
      const { data } = await Axios.get(
        `/api/icwaScreening/${userObj.homeId}/${client._id}`
      );
      setAnswers(data ? answersFrom(data) : emptyAnswers());
      setLoadedLastEditDate(data ? data.lastEditDate : null);
      setLastEditedByName(data ? data.lastEditedByName || "" : "");
    } catch (e) {
      setLoadError(
        e.response?.data?.message || "Error loading the ICWA screening"
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client._id]);

  const setAnswer = (key, value) => {
    setSaved(false);
    setAnswers((prev) => ({ ...prev, [key]: value }));
  };

  const save = async () => {
    const missing = missingAnswers(answers);
    if (missing.length) {
      setSaveError(`Please complete: ${missing.join(", ")}`);
      window.scrollTo(0, 0);
      return;
    }
    if (answers.dateScreened > todayLocal()) {
      setSaveError("Date Screened can't be in the future");
      window.scrollTo(0, 0);
      return;
    }
    setIsSaving(true);
    setSaveError("");
    try {
      const { data } = await Axios.put(
        `/api/icwaScreening/${userObj.homeId}/${client._id}`,
        { ...answers, loadedLastEditDate }
      );
      setLoadedLastEditDate(data.lastEditDate);
      setLastEditedByName(data.lastEditedByName || "");
      setSaved(true);
      window.scrollTo(0, 0);
      if (isNewClient && onFinish) onFinish(true);
    } catch (e) {
      setSaveError(
        e.response?.data?.message || "Error saving the ICWA screening"
      );
      window.scrollTo(0, 0);
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) return <p>Loading...</p>;
  if (loadError) {
    return (
      <div className="formComp">
        <p>{loadError}</p>
        <button className="btn btn-light" onClick={load}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="formComp">
      {isNewClient && !saveError && (
        <div className="alert alert-success inline-notice hide-on-print" role="status">
          <strong>Face Sheet submitted successfully</strong> for{" "}
          {client.childMeta_name}. Next, complete the ICWA screening below.
        </div>
      )}
      <FormAlert doShow={saved} type="success" heading="ICWA screening saved" />
      {saveError && (
        <div className="alert alert-danger inline-notice" role="alert">
          {saveError}
        </div>
      )}
      <div className="formTitleDiv">
        <h2 className="formTitle">
          Indian Child Welfare Act (ICWA) Compliance Screening
        </h2>
      </div>
      <div className="formFieldsMobile">
        <FormActionButtons onPrint={() => window.print()} className="mb-3" />
        {!canEdit && (
          <p style={{ color: "maroon", fontStyle: "italic" }}>
            Your role does not have permission to edit the ICWA screening.
            Viewing in read-only mode.
          </p>
        )}
        {lastEditedByName && (
          <p style={{ fontStyle: "italic" }}>
            Last updated by {lastEditedByName}
          </p>
        )}

        <div className="form-group logInInputField d-flex" style={{ flexWrap: "wrap" }}>
          <div className="mr-4 mb-2">
            <label className="control-label" style={labelStyle}>
              Child's Name
            </label>
            <div>{client.childMeta_name}</div>
          </div>
          <div className="mr-4 mb-2">
            <label className="control-label" style={labelStyle}>
              Date of Birth
            </label>
            <div>{client.childMeta_dob || "-"}</div>
          </div>
          <div className="mr-4 mb-2">
            <label className="control-label" style={labelStyle}>
              Date of Admission/Placement
            </label>
            <div>{client.childMeta_dateOfAdmission || "-"}</div>
          </div>
        </div>

        <fieldset
          disabled={!canEdit || isSaving}
          style={{ border: "none", margin: 0, padding: 0 }}
        >
          <div className="form-group logInInputField">
            <label className="control-label" htmlFor="icwa-dateScreened">
              Date Screened <span style={{ color: "red" }}>*</span>
            </label>
            <input
              id="icwa-dateScreened"
              type="date"
              className="form-control"
              max={todayLocal()}
              value={answers.dateScreened}
              onChange={(e) => setAnswer("dateScreened", e.target.value)}
            />
          </div>

          <h4 className="mt-4">ICWA Screening Questions</h4>
          {QUESTIONS.map((q, i) => (
            <div
              className="form-group logInInputField"
              key={q.key}
              style={{ breakInside: "avoid" }}
            >
              <label className="control-label" style={labelStyle}>
                {i + 1}. {q.text} <span style={{ color: "red" }}>*</span>
              </label>
              <RadioGroup
                name={`icwa-${q.key}`}
                options={q.options}
                value={answers[q.key]}
                onChange={(value) => setAnswer(q.key, value)}
              />
              {q.detailLabel && (
                <>
                  <label
                    className="control-label mt-1"
                    htmlFor={`icwa-${q.key}Detail`}
                  >
                    {q.detailLabel}:
                  </label>
                  <textarea
                    id={`icwa-${q.key}Detail`}
                    className="form-control"
                    rows={2}
                    value={answers[`${q.key}Detail`]}
                    onChange={(e) =>
                      setAnswer(`${q.key}Detail`, e.target.value)
                    }
                  />
                </>
              )}
            </div>
          ))}

          <h4 className="mt-4">
            Current ICWA Status <span style={{ color: "red" }}>*</span>
          </h4>
          <div className="form-group logInInputField">
            {STATUS_OPTIONS.map((option) => (
              <div key={option}>
                <label style={optionLabelStyle}>
                  <input
                    type="radio"
                    name="icwa-status"
                    value={option}
                    checked={answers.icwaStatus === option}
                    onChange={() => setAnswer("icwaStatus", option)}
                    style={radioStyle}
                  />
                  {option}
                </label>
              </div>
            ))}
          </div>

          <div className="form-group logInInputField">
            <label
              className="control-label"
              htmlFor="icwa-comments"
              style={labelStyle}
            >
              Comments/Follow-Up Needed
            </label>
            <textarea
              id="icwa-comments"
              className="form-control"
              rows={4}
              value={answers.comments}
              onChange={(e) => setAnswer("comments", e.target.value)}
            />
          </div>

          <p style={{ fontStyle: "italic", fontSize: "0.85rem" }}>
            Note: This screening form documents information available to the
            operation. The operation should not independently determine tribal
            membership or eligibility for tribal membership. Any indication of
            possible American Indian or Alaska Native heritage should be
            communicated to the child's DFPS caseworker and followed up as
            appropriate.
          </p>
        </fieldset>

        <div
          className="form-group logInInputField hide-on-print"
          style={{ textAlign: "right" }}
        >
          {isNewClient && onFinish && (
            <button
              className="btn btn-light mr-3"
              onClick={() => onFinish(false)}
            >
              Skip for now
            </button>
          )}
          {canEdit && (
            <button className="darkBtn" onClick={save} disabled={isSaving}>
              {isSaving ? "Saving..." : "Save"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default IcwaScreening;
