import React, { Component } from "react";
import FormError from "../FormMods/FormError";
import FormAlert from "../Forms/FormAlert";
import "../../App.css";
import Axios from "axios";
import ClipLoader from "react-spinners/ClipLoader";
import { Form } from "react-bootstrap";
import SignatureCanvas from "react-signature-canvas";
import { GetUserSig } from "../../utils/GetUserSig";
import { FormSuccessAlert } from "../../utils/FormSuccessAlert";
import { FormSavedAlert } from "../../utils/FormSavedAlert";
import { isAdminUser } from "../../utils/AdminReportingRoles";
import TextareaAutosize from "react-textarea-autosize";
import { Container, Row, Col } from "react-bootstrap";

// Follows the same pattern as ClientRefusal.js (autosave, Finish Later /
// Submit, report view with signature). Differences:
//  - It can be opened for a specific child (props.prefillClientId) from the
//    "Discharge" button on the Manage Clients page. If that child already
//    has a draft summary, the draft is resumed instead of starting another.
//  - Submitting it discharges the child: routes/api/dischargeSummary.js
//    marks their Client record inactive and sets their discharge date.

const FORM_TITLE = "Discharge Summary";
const API_ROUTE = "/api/dischargeSummary";
const AUTO_SAVE_MS = 7000;

const localNowIso = () =>
  new Date(new Date().getTime() - new Date().getTimezoneOffset() * 60000).toISOString();

// "YYYY-MM-DD" for a date input.
const localToday = () => localNowIso().slice(0, 10);

// Required before Submit (Finish Later saves whatever is there). Mirrors
// REQUIRED_FIELDS in routes/api/dischargeSummary.js.
const REQUIRED_FIELDS = [
  { key: "noticeType", label: "Notice Type" },
  { key: "noticeDate", label: "Notice Date" },
  { key: "dischargeStatus", label: "Discharge Status" },
  { key: "summaryOfDischarge", label: "Summary of Discharge" },
  { key: "reasonForDischarge", label: "Reason for Discharge" },
  { key: "preparedBy", label: "Prepared By" },
];

// Every form field the route accepts (besides homeId/createDate/status).
const FORM_FIELDS = [
  "childMeta_name",
  "clientId",
  "childDob",
  "personId",
  "provider",
  "resourceId",
  "serviceType",
  "noticeType",
  "noticeDate",
  "dischargeStatus",
  "summaryOfDischarge",
  "reasonForDischarge",
  "interventions",
  "functioningAndNeeds",
  "recommendations",
  "receivingPlacement",
  "effectiveDischargeDate",
  "currentHospital",
  "careCoordinatorAndCpsWorker",
  "cpsSupervisor",
  "documentationReviewed",
  "preparedBy",
];

class DischargeSummary extends Component {
  constructor(props) {
    super(props);
    this.autoSaveInterval = null;
    this.autoSaveCreated = false;
    // The autosave request currently running, if any - Submit waits for it.
    this.autoSaveInFlight = null;
    // True while a Submit / Finish Later is running (see validateForm).
    this.saveInFlight = false;
    // Bumped whenever the form is cleared for a new entry, so a late
    // autosave response can't attach the old record to the blank form.
    this.formGeneration = 0;
    this.state = {
      ...this.blankFields(),
      createdBy: this.props.valuesSet === true ? "" : this.props.userObj.email,
      createdByName:
        this.props.valuesSet === true
          ? ""
          : this.props.userObj.firstName + " " + this.props.userObj.lastName,
      homeId: this.props.valuesSet === true ? "" : this.props.userObj.homeId,
      formHasError: false,
      formSubmitted: false,
      formErrorMessage: "",
      loadingClients: true,
      clients: [],
      resumedDraft: false,
    };
  }

  blankFields = () => {
    const user = this.props.userObj;
    return {
      _id: "",
      lastEditDate: null,
      childMeta_name: "",
      clientId: "",
      childDob: "",
      personId: "",
      provider: "",
      resourceId: "",
      serviceType: "",
      noticeType: "",
      noticeDate: localToday(),
      dischargeStatus: "",
      summaryOfDischarge: "",
      reasonForDischarge: "",
      interventions: "",
      functioningAndNeeds: "",
      recommendations: "",
      receivingPlacement: "",
      effectiveDischargeDate: "",
      currentHospital: "",
      careCoordinatorAndCpsWorker: "",
      cpsSupervisor: "",
      documentationReviewed: "",
      // Prefilled with whoever is entering the form; editable.
      preparedBy: user
        ? `${user.firstName} ${user.lastName}${user.jobTitle ? `, ${user.jobTitle}` : ""}`
        : "",
      createDate: localNowIso(),
      status: "IN PROGRESS",
      childSelected: false,
    };
  };

  toggleSuccessAlert = () => {
    this.setState({
      // Always show it - toggling would hide the popup on a second save in
      // a row (Finish Later, then Submit).
      formSubmitted: true,
      loadingClients: false,
      // Drop an earlier error (e.g. a failed validation) so it doesn't sit
      // beside "Form Submitted" and leave it unclear whether the child was
      // discharged.
      formHasError: false,
      formErrorMessage: "",
    });
  };

  toggleErrorAlert = () => {
    this.setState({
      formHasError: !this.state.formHasError,
      formErrorMessage: "",
    });
  };

  showError = (message) => {
    window.scrollTo(0, 0);
    this.setState({
      formHasError: true,
      formErrorMessage: message,
      loadingClients: false,
    });
  };

  handleFieldInput = (event) => {
    this.setState({ [event.target.id]: event.target.value });
  };

  handleFieldInputDate = (event) => {
    this.setState({ [event.target.id]: event.target.value.concat(":00.000Z") });
  };

  // Only the fields the route accepts - never UI state, and never
  // identity/approval fields, which the server sets from the verified login.
  buildPayload = (status) => {
    const payload = {
      homeId: this.state.homeId,
      createDate: this.state.createDate,
      status,
    };
    FORM_FIELDS.forEach((field) => {
      payload[field] = this.state[field];
    });
    return payload;
  };

  // Server responses carry the saved record plus clientDischarged; keep
  // only the record in state.
  recordFromResponse = (data) => {
    const { clientDischarged, ...record } = data;
    return record;
  };

  resetForm = () => {
    this.formGeneration += 1;
    this.setState({ ...this.blankFields(), resumedDraft: false });
  };

  runAutoSave = async (generation) => {
    if (!this.state.clientId) return;
    try {
      if (this.autoSaveCreated) {
        // The create is still in flight - nothing to update yet.
        if (!this.state._id) return;
        const { data } = await Axios.put(
          `${API_ROUTE}/${this.state.homeId}/${this.state._id}`,
          this.buildPayload(this.state.status)
        );
        if (generation !== this.formGeneration) return;
        this.setState({ lastEditDate: data.lastEditDate });
      } else {
        // Set before the request resolves so a slow create can't be
        // followed by a second create on the next tick.
        this.autoSaveCreated = true;
        const { data } = await Axios.post(API_ROUTE, this.buildPayload(this.state.status));
        if (generation !== this.formGeneration) return;
        this.setState({ _id: data._id, lastEditDate: data.lastEditDate });
      }
    } catch (e) {
      if (generation !== this.formGeneration) return;
      // The form changed underneath this one (409) or this user may no
      // longer edit it (403): stop autosaving rather than repeat the error.
      const httpStatus = e.response && e.response.status;
      if (httpStatus === 409 || httpStatus === 403) clearInterval(this.autoSaveInterval);
      console.log(e);
      if (!this.state._id) this.autoSaveCreated = false;
      const serverMessage = e.response && e.response.data && e.response.data.error;
      this.showError(serverMessage || `Error saving ${FORM_TITLE}`);
    }
  };

  autoSave = async () => {
    if (this.autoSaveInFlight) return;
    const run = this.runAutoSave(this.formGeneration);
    this.autoSaveInFlight = run;
    try {
      await run;
    } finally {
      if (this.autoSaveInFlight === run) this.autoSaveInFlight = null;
    }
  };

  submit = async (save) => {
    const status = save ? this.state.status : "COMPLETED";
    const childName = this.state.childMeta_name;
    clearInterval(this.autoSaveInterval);
    // Let an autosave that's already running finish first, so this updates
    // the record it created instead of creating a second one.
    if (this.autoSaveInFlight) await this.autoSaveInFlight;
    try {
      let data;
      if (this.props.valuesSet || this.state._id) {
        ({ data } = await Axios.put(
          `${API_ROUTE}/${this.state.homeId}/${this.state._id}`,
          this.buildPayload(status)
        ));
        this.setState({ ...this.recordFromResponse(data), loadingClients: false });
        if (this.props.doUpdateFormDates) {
          this.props.doUpdateFormDates(data.createDate);
        }
      } else {
        ({ data } = await Axios.post(API_ROUTE, this.buildPayload(status)));
        this.setState({ ...this.recordFromResponse(data), loadingClients: false });
      }
      window.scrollTo(0, 0);
      if (data.clientDischarged === false) {
        // The summary saved, but the child's record wasn't updated.
        this.showError(
          `The Discharge Summary was submitted, but ${childName || "the child"} could not be moved to Inactive. Please contact an administrator.`
        );
      } else {
        this.toggleSuccessAlert();
      }
      if (!this.props.valuesSet) {
        // A fresh blank form - drop the saved record, reload the client list
        // (a submitted summary removes its child from it), and restart
        // autosave from scratch.
        this.autoSaveCreated = false;
        this.resetForm();
        if (status === "COMPLETED") await this.getClients();
        this.startAutoSave();
      }
    } catch (e) {
      console.log(e);
      const serverMessage = e.response && e.response.data && e.response.data.error;
      this.showError(serverMessage || `Error submitting ${FORM_TITLE}`);
      const httpStatus = e.response && e.response.status;
      if (!this.props.valuesSet && httpStatus !== 409 && httpStatus !== 403) {
        this.startAutoSave();
      }
    }
  };

  // One Submit / Finish Later at a time (the buttons are also disabled
  // meanwhile via isSaving).
  validateForm = async (save) => {
    if (this.saveInFlight) return;
    this.saveInFlight = true;
    this.setState({ isSaving: true });
    try {
      await this.runValidateForm(save);
    } catch (e) {
      console.log(e);
      this.showError(`Error submitting ${FORM_TITLE}`);
    } finally {
      this.saveInFlight = false;
      this.setState({ isSaving: false });
    }
  };

  runValidateForm = async (save) => {
    if (!save) {
      const missing = REQUIRED_FIELDS.filter(
        ({ key }) => !String(this.state[key] || "").trim()
      ).map(({ label }) => label);
      if (missing.length) {
        this.showError(`Please complete the following field(s): ${missing.join(", ")}`);
        return;
      }
      const { data: createdUserData } = await GetUserSig(
        this.props.userObj.email,
        this.props.userObj.homeId
      );
      if (
        !createdUserData.signature ||
        Array.isArray(createdUserData.signature) === false ||
        !createdUserData.signature.length > 0
      ) {
        this.showError(
          `User signature required to submit a form. Create a new signature under 'Manage Profile'.`
        );
        return;
      }
      // Only a new submission discharges the child - confirm that first.
      if (this.state.status !== "COMPLETED") {
        const confirmed = window.confirm(
          `Submitting this Discharge Summary will discharge ${
            this.state.childMeta_name || "this child"
          } and move them to Inactive. Continue?`
        );
        if (!confirmed) return;
      }
    }
    this.setState({ loadingClients: true });
    await this.submit(save);
  };

  startAutoSave = () => {
    clearInterval(this.autoSaveInterval);
    this.autoSaveInterval = setInterval(this.autoSave, AUTO_SAVE_MS);
  };

  componentWillUnmount() {
    clearInterval(this.autoSaveInterval);
  }

  setValues = async () => {
    const formData = this.props.formData;
    await this.setState({
      ...formData,
      loadingClients: false,
    });

    try {
      const { data: createdUserData } = await GetUserSig(
        // The signer is whoever submitted the form (older records: its creator).
        formData.submittedBy || formData.createdBy,
        this.props.userObj.homeId
      );
      if (this.staffSigCanvas && createdUserData.signature && createdUserData.signature.length) {
        this.staffSigCanvas.fromData(createdUserData.signature);
      }
      if (this.staffSigCanvas) this.staffSigCanvas.off();
    } catch (e) {
      console.log(e);
    }
  };

  getClients = async () => {
    try {
      let { data: clients } = await Axios.get(
        `/api/client/${this.props.userObj.homeId}?active=true`
      );
      clients = clients.filter((client) => {
        return !client.hasOwnProperty("active") || client.active === true;
      });
      this.setState({ clients, loadingClients: false });
      return clients;
    } catch (e) {
      console.log(e);
      alert("Error loading clients");
      return [];
    }
  };

  // Opened from the Discharge button: start on that child.
  applyPrefillClient = async (clients) => {
    const client = clients.find((c) => c._id === this.props.prefillClientId);
    if (client) await this.resumeOrStart(client);
  };

  // Resume this child's existing draft if there is one, otherwise start a
  // new summary for them - so the Discharge button and the forms menu both
  // continue a Finish Later draft instead of starting a second summary.
  resumeOrStart = async (client) => {
    try {
      const { data: drafts } = await Axios.get(
        `${API_ROUTE}/${this.props.userObj.homeId}`,
        { params: { clientId: client._id, status: "IN PROGRESS" } }
      );
      if (Array.isArray(drafts) && drafts.length) {
        const draft = drafts[0];
        const fields = {};
        FORM_FIELDS.forEach((field) => {
          if (draft[field] !== undefined && draft[field] !== null) fields[field] = draft[field];
        });
        // Autosave/submit now update this draft instead of creating another.
        this.autoSaveCreated = true;
        this.setState({
          ...fields,
          _id: draft._id,
          createDate: draft.createDate,
          lastEditDate: draft.lastEditDate,
          status: draft.status,
          childSelected: true,
          resumedDraft: true,
        });
        return;
      }
    } catch (e) {
      // Couldn't check for a draft - start a new one rather than block.
      console.log(e);
    }
    this.applyClient(client);
  };

  async componentDidMount() {
    if (this.props.valuesSet) {
      this.setValues();
    } else {
      const clients = await this.getClients();
      if (this.props.prefillClientId) await this.applyPrefillClient(clients);
      this.startAutoSave();
    }
  }

  // Selecting a child fills the header from their Face Sheet - only into
  // blank fields, so it never overwrites something already typed.
  applyClient = (client) => {
    const fromClient = {
      childDob: client.childMeta_dob,
      personId: client.childMeta_cpsNumber,
      careCoordinatorAndCpsWorker: client.childMeta_caseWorker,
    };
    const prefill = {};
    Object.keys(fromClient).forEach((key) => {
      if (fromClient[key] && !String(this.state[key] || "").trim()) {
        prefill[key] = String(fromClient[key]);
      }
    });
    this.setState({
      ...prefill,
      childSelected: true,
      childMeta_name: client.childMeta_name,
      clientId: client._id,
    });
  };

  handleClientSelect = async (event) => {
    const client = this.state.clients.find((c) => c._id === event.target.value);
    if (!client) return;
    // Nothing saved on this form yet: pick up the child's draft if they
    // have one. (Once this form has its own record, switching child just
    // moves that record to the new child, as on the other forms.)
    if (!this.state._id && !this.autoSaveCreated) {
      await this.resumeOrStart(client);
    } else {
      this.applyClient(client);
    }
  };

  // Approved records are read-only (the route rejects non-admin edits to
  // them, and the save buttons are hidden once approved).
  isLocked = () => {
    if (!this.props.valuesSet) return false;
    const { formData, userObj } = this.props;
    if (formData.approved) return true;
    // Mirrors canEditForm in utils/formIntegrity.js: a submitted form is
    // read-only except to its author or an admin.
    if (formData.status !== "COMPLETED" || isAdminUser(userObj)) return false;
    const isAuthor = formData.submittedById
      ? formData.submittedById === userObj._id
      : formData.createdById
      ? formData.createdById === userObj._id
      : formData.createdBy === userObj.email;
    return !isAuthor;
  };

  isDisabled = () => {
    if (this.isLocked()) return true;
    return !this.props.valuesSet && !this.state.childSelected;
  };

  renderTextInput = (id, label, { type = "text", placeholder, md = 4 } = {}) => (
    <Col md={md} className="print-column">
      <div className="form-group logInInputField">
        <label className="control-label">{label}</label>{" "}
        <input
          id={id}
          onChange={this.handleFieldInput}
          value={this.state[id] || ""}
          className="form-control"
          type={type}
          placeholder={placeholder}
          disabled={this.isDisabled()}
        />
      </div>
    </Col>
  );

  renderTextArea = (id, label, placeholder, minRows = 3) => (
    <Row>
      <Col md={12} className="print-column">
        <div className="form-group logInInputField">
          <label className="control-label">{label}</label>{" "}
          <TextareaAutosize
            id={id}
            onChange={this.handleFieldInput}
            value={this.state[id] || ""}
            className="form-control"
            minRows={minRows}
            placeholder={placeholder}
            disabled={this.isDisabled()}
          />
        </div>
      </Col>
    </Row>
  );

  renderFields = () => {
    const isAdmin = isAdminUser(this.props.userObj);
    // The child can be changed on a draft, but not once submitted (they've
    // been discharged by then).
    const lockChild = this.isLocked() || this.state.status === "COMPLETED";
    return (
      <Container className="print-container">
        <Row>
          <Col md={6} className="print-column">
            <div className="form-group logInInputField">
              <label className="control-label">Create Date</label>{" "}
              <input
                id="createDate"
                onChange={this.handleFieldInputDate}
                value={this.state.createDate ? this.state.createDate.slice(0, -8) : ""}
                className="form-control"
                type="datetime-local"
                // Back-dating an already-saved record is admin/supervisor
                // only (see utils/applyCreateDateEdit.js server-side).
                disabled={this.props.valuesSet ? !isAdmin : false}
                title={
                  this.props.valuesSet && !isAdmin
                    ? "Only an admin or supervisor can change the creation date after a form has been saved."
                    : undefined
                }
              />{" "}
              {this.state.createDateEditedBy && (
                <small className="text-muted d-block mt-1">
                  Creation date corrected by {this.state.createDateEditedBy}
                  {this.state.createDateEditedAt
                    ? ` on ${new Date(this.state.createDateEditedAt).toLocaleString()}`
                    : ""}
                  {this.state.originalCreateDate
                    ? ` (originally ${new Date(this.state.originalCreateDate).toLocaleString()})`
                    : ""}
                </small>
              )}
            </div>
          </Col>
          <Col md={6} className="print-column">
            <div className="form-group logInInputField">
              <label className="control-label">Child's Name</label>{" "}
              {this.props.valuesSet || lockChild ? (
                <input
                  id="childMeta_name"
                  value={this.state.childMeta_name}
                  className="form-control"
                  type="text"
                  disabled
                />
              ) : (
                <Form.Control
                  as="select"
                  value={this.state.clientId}
                  onChange={this.handleClientSelect}
                >
                  <option value="" disabled>
                    Choose...
                  </option>
                  {this.state.clients.map((client) => (
                    <option key={client._id} value={client._id}>
                      {client.childMeta_name}
                    </option>
                  ))}
                </Form.Control>
              )}
            </div>
          </Col>
        </Row>

        <Row>
          {this.renderTextInput("childDob", "Date of Birth")}
          {this.renderTextInput("personId", "Person ID")}
          {this.renderTextInput("provider", "Provider")}
        </Row>
        <Row>
          {this.renderTextInput("resourceId", "Resource ID")}
          {this.renderTextInput("serviceType", "Service Type")}
          {this.renderTextInput("noticeType", "Notice Type", {
            placeholder: "e.g. 14-day, Emergency",
          })}
        </Row>
        <Row>{this.renderTextInput("noticeDate", "Notice Date", { type: "date" })}</Row>

        {this.renderTextArea(
          "dischargeStatus",
          "Discharge Status",
          "e.g. Discharge requested / completed, and anything not yet known",
          2
        )}

        <h5 className="mt-3">Summary of Discharge</h5>
        {this.renderTextArea(
          "summaryOfDischarge",
          "Summary of Discharge",
          "Notice submitted, dates, and the events leading to discharge"
        )}
        {this.renderTextArea(
          "reasonForDischarge",
          "Reason for Discharge",
          "Why the placement is ending, and whether it is a planned step-down"
        )}
        {this.renderTextArea(
          "interventions",
          "Interventions and Placement Stabilization Efforts",
          "What staff did to try to maintain the placement"
        )}
        {this.renderTextArea(
          "functioningAndNeeds",
          "Functioning and Identified Needs",
          "Strengths, needs, and observations (note anything that is not a confirmed diagnosis)"
        )}
        {this.renderTextArea(
          "recommendations",
          "Recommendations for Continued Care",
          "Recommendations for the receiving placement and care team"
        )}

        <h5 className="mt-3">Transition Information</h5>
        <Row>
          {this.renderTextInput("receivingPlacement", "Receiving Placement")}
          {this.renderTextInput("effectiveDischargeDate", "Effective Discharge Date", {
            type: "date",
          })}
          {this.renderTextInput("currentHospital", "Current Hospital")}
        </Row>
        <Row>
          {this.renderTextInput("careCoordinatorAndCpsWorker", "Care Coordinator and CPS Worker", {
            md: 6,
          })}
          {this.renderTextInput("cpsSupervisor", "CPS Supervisor", { md: 6 })}
        </Row>

        <h5 className="mt-3">Documentation Reviewed</h5>
        {this.renderTextArea(
          "documentationReviewed",
          "Documentation Reviewed",
          "Notices, hospital letters, and other records this summary is based on"
        )}

        <h5 className="mt-3">Authorization</h5>
        <Row>
          {this.renderTextInput("preparedBy", "Prepared By (name and title)", { md: 6 })}
        </Row>
      </Container>
    );
  };

  renderSaveButtons = () => {
    const disabled = this.isDisabled();
    return (
      <>
        <FormError errorId={this.props.id + "-error"} />
        <Row className="save-submit-row">
          <div style={{ display: "flex", width: "46%" }}>
            <button
              className="lightBtn hide hide-on-print save-submit-btn"
              style={{
                width: "100%",
                display: this.state.status === "COMPLETED" ? "none" : "block",
              }}
              disabled={disabled || this.state.isSaving}
              onClick={() => {
                this.validateForm(true);
              }}
            >
              Finish Later
            </button>
          </div>
          <div style={{ display: "flex", width: "46%" }}>
            <button
              className="darkBtn hide hide-on-print save-submit-btn"
              style={{ width: "100%" }}
              disabled={disabled || this.state.isSaving}
              onClick={() => {
                this.validateForm(false);
              }}
            >
              Submit
            </button>
          </div>
        </Row>
      </>
    );
  };

  renderAlerts = () =>
    this.state.formSubmitted || this.state.formHasError ? (
      <React.Fragment>
        {this.state.formSubmitted &&
          (this.props.valuesSet ? <FormSavedAlert /> : <FormSuccessAlert />)}
        <FormAlert
          doShow={this.state.formHasError}
          toggleErrorAlert={this.toggleErrorAlert}
          type="danger"
          heading="Error Submitting form"
        >
          <p>{this.state.formErrorMessage}</p>
        </FormAlert>
      </React.Fragment>
    ) : (
      <React.Fragment />
    );

  renderLoading = () => (
    <div className="formLoadingDiv">
      <div>
        <ClipLoader className="formSpinner" size={50} color={"#ffc107"} />
      </div>
      <p>Loading...</p>
    </div>
  );

  render() {
    if (!this.props.valuesSet) {
      return (
        <div className="formComp">
          {this.renderAlerts()}
          <div className="formTitleDiv">
            <h2 className="formTitle">{FORM_TITLE}</h2>
            <h5 className="text-center hide-on-print" style={{ color: "rgb(119 119 119 / 93%)" }}>
              {this.state.lastEditDate ? (
                <i>
                  {" "}
                  Last Saved:
                  {`${new Date(this.state.lastEditDate)
                    .toTimeString()
                    .replace(/\s.*/, "")} - ${new Date(this.state.lastEditDate).toDateString()}`}
                </i>
              ) : (
                "-"
              )}
            </h5>
            {this.state.resumedDraft && (
              <p className="text-center hide-on-print text-muted">
                Continuing the draft Discharge Summary already started for{" "}
                {this.state.childMeta_name}.
              </p>
            )}
          </div>
          {this.state.loadingClients && this.renderLoading()}
          <div style={{ display: this.state.loadingClients ? "none" : "block" }}>
            {this.renderFields()}
            {this.renderSaveButtons()}
          </div>
        </div>
      );
    }

    return (
      <div className="formComp">
        {this.renderAlerts()}
        <div className="formTitleDivReport">
          <h2 className="formTitle">{FORM_TITLE}</h2>
        </div>
        <div className="formFieldsMobileReport">
          {this.state.loadingClients && this.renderLoading()}
          <div style={{ display: this.state.loadingClients ? "none" : "block" }}>
            {this.renderFields()}
            <div
              className="sigSection"
              style={{ display: this.state.status === "IN PROGRESS" ? "none" : "block" }}
            >
              <label className="control-label">Signature</label>{" "}
              <div id="sigCanvasDiv">
                <SignatureCanvas
                  ref={(ref) => {
                    this.staffSigCanvas = ref;
                  }}
                  style={{ border: "solid" }}
                  penColor="black"
                  clearOnResize={false}
                  canvasProps={{ width: 300, height: 100, className: "sigCanvas" }}
                  backgroundColor="#eeee"
                />
              </div>
              <small className="text-muted">
                {this.state.submittedByName || this.state.createdByName}
                {this.state.submittedAt
                  ? ` - ${new Date(this.state.submittedAt).toLocaleDateString()}`
                  : this.state.createDate
                  ? ` - ${new Date(this.state.createDate).toLocaleDateString()}`
                  : ""}
              </small>
            </div>
            {!this.isLocked() && this.renderSaveButtons()}
          </div>
        </div>
      </div>
    );
  }
}

export default DischargeSummary;
