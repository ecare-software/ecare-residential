import React, { useState, useEffect, useRef, useLayoutEffect, useContext } from "react";
import SeriousIncidentNavContext from "../../context/SeriousIncidentNavContext";
import { Container, Form } from "react-bootstrap";
import "../../App.css";
import ClientOption from "../../utils/ClientOption.util";
import axios from "axios";
import Cookies from "universal-cookie";
import SignatureCanvas from "react-signature-canvas";
import { GetUserSig } from "../../utils/GetUserSig";
import { isAdminUser } from "../../utils/AdminReportingRoles";
import { lockedShiftIndexes, joinShiftNames, signedElsewhereNotice } from "../../utils/dailyProgressShiftLock";
import {
  mapDailyIntake,
  mapRecTherapeuticActivity,
  mapLevelOfPrecaution,
  mapHygieneCompleted,
  mapDailyChoresCompleted,
  mapMedicationCompliance,
  mapStaffIntervention,
  mapResidentBehaviorPerformance,
  mapStaffInitials,
  mapTimeline
} from "../../utils/formDataMapper";

const cookies = new Cookies();
const BOX_WIDTH = 120;
const userObj = cookies.get("userObj");

const DailyProgressTwo = ({ valuesSet, formData: propFormData, userObj: propUserObj, doUpdateFormDates }) => {
  // Main component for Daily Progress Note Two
  const { openSeriousIncidentReport } = useContext(SeriousIncidentNavContext);

  // Use a ref to track if the form has been saved
  const formSavedRef = useRef(false);

  const initialFormData = {
    createDate: "",
    clients: [],
    clientId: "",
    _id: "",
    lastEditDate: "",
    childSelected: false,
    approved: false,
    childMeta_name: "",
    createdByName: userObj
      ? `${userObj.firstName} ${userObj.lastName}`
      : "",
    status: "IN_PROGRESS",
  };

  // Initialize with propFormData if available, ensuring child data is properly set
  const getInitialState = () => {
    if (propFormData) {
      console.log("Initializing with propFormData:", propFormData);
      return {
        ...initialFormData,
        ...propFormData,
        childSelected: true,
        childMeta_name: propFormData.childMeta_name || (propFormData.child && propFormData.child.name) || ""
      };
    }
    return initialFormData;
  };

  const [formData, setFormData] = useState(getInitialState);

  const [shiftSummary, setShiftSummary] = useState({ shift1: "", shift2: "", shift3: "" });
  const [clothingDescription, setClothingDescription] = useState({ shirtBottoms: "", shoes: "", other: "" });
  const [initials, setInitials] = useState(["", "", ""]);
  const [titles, setTitles] = useState(["", "", ""]);
  const [selectedShifts, setSelectedShifts] = useState(["", "", ""]);
  const [showSignature, setShowSignature] = useState([false, false, false]);

  // Number of shift columns shown on the form (2 = AM/PM only, 3 = AM/PM/NOC)
  const [shiftCount, setShiftCount] = useState(propFormData?.shiftCount || 3);

  const effectiveUserObj = propUserObj || userObj;

  // Determine current shift based on the number of valid signatures,
  // capped at the last shift this form actually has (shiftCount). A
  // 2-shift (AM/PM) form should never report "shift3" - there's no NOC
  // shift for it to be in.
  const determineCurrentShift = () => {
    if (!propFormData || !propFormData.signatureSection || !propFormData.signatureSection.signatures) {
      return "shift1"; // New form, no signatures
    }

    // Count valid signatures (data URLs with sufficient length)
    const validSignatures = propFormData.signatureSection.signatures.filter(
      sig => typeof sig === 'string' && sig.startsWith('data:image/') && sig.length > 100
    );

    const signatureCount = validSignatures.length;
    const lastShiftNumber = shiftCount === 2 ? 2 : 3;

    // 0 signatures -> shift1, 1 -> shift2, 2+ -> shift3 - but never past
    // the last shift this form has.
    const shiftNumber = Math.min(signatureCount + 1, lastShiftNumber);
    return `shift${shiftNumber}`;
  };

  // Use the determined shift instead of user's shift
  const currentShift = determineCurrentShift();

  const labels = {
    levelOfPrecaution: ["LEVEL OF PRECAUTION:", "Visual:", "Suicidal:", "Homicidal:", "1:1:", "AWOL:"],
    hygiene: ["HYGIENE COMPLETED:", "Yes:", "Refused:", "Needed Assistance:"],
    dailyChores: ["DAILY CHORES COMPLETED:", "Yes:", "Needed Prompting:", "Refused:"],
    medicationCompliance: ["MEDICATION COMPLIANCE:", "Yes:", "Needed Prompting:", "Medication Teaching:"],
    dailyIntake: ["DAILY INTAKE", "Breakfast", "Lunch", "Dinner"],
    staffIntervention: [
      "STAFF INTERVENTION:",
      "Supporting/Encouraging by giving positive feedback:",
      "Redirects for disrupting conversation in group or activity:",
    ],
    residentBehavior: [
      "RESIDENT BEHAVIOR PERFORMANCE:",
      "Receptive to information from staff & peers:",
      "Enthusiastic and helpful to others:",
      "Identifies potential solutions for problem solving:",
      "Participates well in group/activities:",
      "Follows instructions well:",
      "Destruction of property:",
      "Physical Aggression towards others:",
      "Temper Outburst:",
      "Non-Compliance with program/house rules:",
      "Verbal Aggression towards peers:",
      "Verbal aggression towards staff:",
      "Sexual Misconduct:",
      "Limited Eye Contact:",
      "Refuse to Process with Staff:",
      "Inappropriate Behavior Conversation:",
      "Self-injurious behavior:",
      "Isolation:",
      "Bullies/Mean to others:",
      "Peer Interaction Issues:",
      "Cursing/Profanity:",
      "Acts Fearful:",
      "Demanding for Attention:",
      "Lies/Manipulation:",
      "Passive Aggressive:",
      "Stealing:",
      "Agitates others:",
      "Sudden Mood Changes:",
      "Not Following Directions:",
      "Disruptive Behavior:",
    ],
    recTherapeutic: [
      "RECREATIONAL/THERAPEUTIC ACTIVITY:",
      "Activity Exercise with trainer/Interactive games:",
      "Participation:",
      "Peer Interaction:",
      "Why is this activity therapeutic for this resident?",
      "Physical/Fitness Peer Interaction:",
    ],
    timeTable: [
      "9:00PM",
      "9:15PM:",
      "9:30PM:",
      "9:45PM:",
      "10:00PM",
      "10:15PM",
      "10:30PM",
      "10:45PM",
      "11:00PM",
      "11:15PM",
      "11:30PM",
      "11:45PM",
      "12:00AM",
      "12:15AM",
      "12:30AM",
      "12:45AM",
      "1:00AM",
      "1:15AM",
      "1:30AM",
      "1:45AM",
      "2:00AM",
      "2:15AM",
      "2:30AM",
      "2:45AM",
      "3:00AM",
      "3:15AM",
      "3:30AM",
      "3:45AM",
      "4:00AM",
      "4:15AM",
      "4:30AM",
      "4:45AM",
      "5:00AM",
      "5:15AM",
      "5:30AM",
      "5:45AM",
      "6:00AM",
      "6:15AM"
    ]
  };

  useEffect(() => {
    const fetchClients = async () => {
      if (!userObj?.homeId && !propUserObj?.homeId) return;
      try {
        const homeId = propUserObj?.homeId || userObj?.homeId;
        const { data } = await axios.get(`/api/client/${homeId}?active=true`);
        if (!Array.isArray(data)) {
          throw new Error(`Unexpected clients response: ${typeof data}`);
        }
        const activeClients = data.filter(
          (client) => !client.hasOwnProperty("active") || client.active === true
        );
        setFormData((prev) => ({ ...prev, clients: activeClients }));
      } catch (error) {
        console.error("Error loading clients", error);
        const status = error?.response?.status;
        if (status === 401) {
          alert("Your session has expired. Please log in again to load clients.");
        } else if (status === 403) {
          alert("You don't have permission to view clients for this home.");
        } else {
          alert("Error loading clients");
        }
      }
    };

    fetchClients();
  }, [userObj?.homeId, propUserObj?.homeId]);

  // Loads every per-shift section (checkboxes, intake, radios, timeline)
  // from a stored report into the form's state. Used when an existing report
  // opens, and after each save: the server keeps a signed shift's stored
  // values whatever the request sent, so the form must show what was saved.
  function loadSections(report) {
    // Populate checkbox states from report
    if (report.levelOfPrecaution) {
      const newChecked = initCheckState(labels.levelOfPrecaution.slice(1));

      // Handle if levelOfPrecaution is a string
      if (typeof report.levelOfPrecaution === 'string') {
        // Initialize an empty object structure
        report.levelOfPrecaution = {
          visuals: { shift1: false, shift2: false, shift3: false },
          suicidal: { shift1: false, shift2: false, shift3: false },
          homicidal: { shift1: false, shift2: false, shift3: false },
          oneToOne: { shift1: false, shift2: false, shift3: false },
          awol: { shift1: false, shift2: false, shift3: false }
        };
      }

      // Map the data to the checkboxes
      if (report.levelOfPrecaution.visuals) {
        newChecked[0][0] = report.levelOfPrecaution.visuals.shift1 || false;
        newChecked[0][1] = report.levelOfPrecaution.visuals.shift2 || false;
        newChecked[0][2] = report.levelOfPrecaution.visuals.shift3 || false;
      }

      if (report.levelOfPrecaution.suicidal) {
        newChecked[1][0] = report.levelOfPrecaution.suicidal.shift1 || false;
        newChecked[1][1] = report.levelOfPrecaution.suicidal.shift2 || false;
        newChecked[1][2] = report.levelOfPrecaution.suicidal.shift3 || false;
      }

      if (report.levelOfPrecaution.homicidal) {
        newChecked[2][0] = report.levelOfPrecaution.homicidal.shift1 || false;
        newChecked[2][1] = report.levelOfPrecaution.homicidal.shift2 || false;
        newChecked[2][2] = report.levelOfPrecaution.homicidal.shift3 || false;
      }

      if (report.levelOfPrecaution.oneToOne) {
        newChecked[3][0] = report.levelOfPrecaution.oneToOne.shift1 || false;
        newChecked[3][1] = report.levelOfPrecaution.oneToOne.shift2 || false;
        newChecked[3][2] = report.levelOfPrecaution.oneToOne.shift3 || false;
      }

      if (report.levelOfPrecaution.awol) {
        newChecked[4][0] = report.levelOfPrecaution.awol.shift1 || false;
        newChecked[4][1] = report.levelOfPrecaution.awol.shift2 || false;
        newChecked[4][2] = report.levelOfPrecaution.awol.shift3 || false;
      }

      setChecked(newChecked);
    }

    // Populate hygiene checkboxes
    if (report.hygieneCompleted) {
      const newHygieneChecked = initCheckState(labels.hygiene.slice(1));

      if (report.hygieneCompleted.yes) {
        newHygieneChecked[0][0] = report.hygieneCompleted.yes.shift1 || false;
        newHygieneChecked[0][1] = report.hygieneCompleted.yes.shift2 || false;
        newHygieneChecked[0][2] = report.hygieneCompleted.yes.shift3 || false;
      }

      if (report.hygieneCompleted.refused) {
        newHygieneChecked[1][0] = report.hygieneCompleted.refused.shift1 || false;
        newHygieneChecked[1][1] = report.hygieneCompleted.refused.shift2 || false;
        newHygieneChecked[1][2] = report.hygieneCompleted.refused.shift3 || false;
      }

      if (report.hygieneCompleted.needAssistance) {
        newHygieneChecked[2][0] = report.hygieneCompleted.needAssistance.shift1 || false;
        newHygieneChecked[2][1] = report.hygieneCompleted.needAssistance.shift2 || false;
        newHygieneChecked[2][2] = report.hygieneCompleted.needAssistance.shift3 || false;
      }

      setHygieneChecked(newHygieneChecked);
    }

    // Populate daily chores checkboxes
    if (report.dailyChoresCompleted) {
      const newDailyChoresChecked = initCheckState(labels.dailyChores.slice(1));

      if (report.dailyChoresCompleted.yes) {
        newDailyChoresChecked[0][0] = report.dailyChoresCompleted.yes.shift1 || false;
        newDailyChoresChecked[0][1] = report.dailyChoresCompleted.yes.shift2 || false;
        newDailyChoresChecked[0][2] = report.dailyChoresCompleted.yes.shift3 || false;
      }

      if (report.dailyChoresCompleted.neededPrompting) {
        newDailyChoresChecked[1][0] = report.dailyChoresCompleted.neededPrompting.shift1 || false;
        newDailyChoresChecked[1][1] = report.dailyChoresCompleted.neededPrompting.shift2 || false;
        newDailyChoresChecked[1][2] = report.dailyChoresCompleted.neededPrompting.shift3 || false;
      }

      if (report.dailyChoresCompleted.refused) {
        newDailyChoresChecked[2][0] = report.dailyChoresCompleted.refused.shift1 || false;
        newDailyChoresChecked[2][1] = report.dailyChoresCompleted.refused.shift2 || false;
        newDailyChoresChecked[2][2] = report.dailyChoresCompleted.refused.shift3 || false;
      }

      setDailyChoresChecked(newDailyChoresChecked);
    }

    // Populate medication compliance checkboxes
    if (report.medicationCompliance) {
      const newMedicationChecked = initCheckState(labels.medicationCompliance.slice(1));

      if (report.medicationCompliance.yes) {
        newMedicationChecked[0][0] = report.medicationCompliance.yes.shift1 || false;
        newMedicationChecked[0][1] = report.medicationCompliance.yes.shift2 || false;
        newMedicationChecked[0][2] = report.medicationCompliance.yes.shift3 || false;
      }

      if (report.medicationCompliance.neededPrompting) {
        newMedicationChecked[1][0] = report.medicationCompliance.neededPrompting.shift1 || false;
        newMedicationChecked[1][1] = report.medicationCompliance.neededPrompting.shift2 || false;
        newMedicationChecked[1][2] = report.medicationCompliance.neededPrompting.shift3 || false;
      }

      if (report.medicationCompliance.medicationTraining) {
        newMedicationChecked[2][0] = report.medicationCompliance.medicationTraining.shift1 || false;
        newMedicationChecked[2][1] = report.medicationCompliance.medicationTraining.shift2 || false;
        newMedicationChecked[2][2] = report.medicationCompliance.medicationTraining.shift3 || false;
      }

      setMedicationChecked(newMedicationChecked);
    }

    // Populate daily intake
    if (report.dailyIntake) {
      const newDailyIntake = labels.dailyIntake.slice(1).map(() => Array(3).fill(""));

      if (report.dailyIntake.breakfast) {
        newDailyIntake[0][0] = report.dailyIntake.breakfast.shift1 || "";
        newDailyIntake[0][1] = report.dailyIntake.breakfast.shift2 || "";
        newDailyIntake[0][2] = report.dailyIntake.breakfast.shift3 || "";
      }

      if (report.dailyIntake.lunch) {
        newDailyIntake[1][0] = report.dailyIntake.lunch.shift1 || "";
        newDailyIntake[1][1] = report.dailyIntake.lunch.shift2 || "";
        newDailyIntake[1][2] = report.dailyIntake.lunch.shift3 || "";
      }

      if (report.dailyIntake.dinner) {
        newDailyIntake[2][0] = report.dailyIntake.dinner.shift1 || "";
        newDailyIntake[2][1] = report.dailyIntake.dinner.shift2 || "";
        newDailyIntake[2][2] = report.dailyIntake.dinner.shift3 || "";
      }

      setDailyIntake(newDailyIntake);
    }

    // Populate staff intervention checkboxes
    if (report.staffIntervention) {
      const newStaffInterventionChecked = initCheckState(labels.staffIntervention.slice(1));

      if (report.staffIntervention.supportingEncouragingPositiveFeedback) {
        newStaffInterventionChecked[0][0] = report.staffIntervention.supportingEncouragingPositiveFeedback.shift1 || false;
        newStaffInterventionChecked[0][1] = report.staffIntervention.supportingEncouragingPositiveFeedback.shift2 || false;
        newStaffInterventionChecked[0][2] = report.staffIntervention.supportingEncouragingPositiveFeedback.shift3 || false;
      }

      if (report.staffIntervention.redirectsDisruptingConversation) {
        newStaffInterventionChecked[1][0] = report.staffIntervention.redirectsDisruptingConversation.shift1 || false;
        newStaffInterventionChecked[1][1] = report.staffIntervention.redirectsDisruptingConversation.shift2 || false;
        newStaffInterventionChecked[1][2] = report.staffIntervention.redirectsDisruptingConversation.shift3 || false;
      }

      setStaffInterventionChecked(newStaffInterventionChecked);
    }

    // Populate resident behavior checkboxes
    if (report.residentBehaviorPerformance) {
      const newResidentChecked = initCheckState(labels.residentBehavior.slice(1));

      // Map each field to the corresponding checkbox
      const fieldMapping = {
        receptiveToInformationFromStaffAndPeers: 0,
        enthusiasticAndHelpFulToOthers: 1,
        IdentifiesPotentialSoultionsForProblemSolving: 2,
        participatesWellInGroupActivities: 3,
        followsInstructionsWell: 4,
        destructionOfProperty: 5,
        physicalAggressionTowardsOthers: 6,
        temperOutburst: 7,
        NoncomplianceWithProgramHouseRules: 8,
        verbalAggressionTowardsPeers: 9,
        verbalAggressionTwoardsStaff: 10,
        sexualMisconduct: 11,
        limitedEyeContact: 12,
        refuseToProcessWithStaff: 13,
        InappropiateBehaviorConversation: 14,
        selfInjuriousBehavior: 15,
        isolation: 16,
        bulliesMeanToOthers: 17,
        peerInteractionIssues: 18,
        cursingAndProfanity: 19,
        actsFearful: 20,
        demandingForAttention: 21,
        liesAndManipulation: 22,
        passiveAggressive: 23,
        stealing: 24,
        agitatesOthers: 25,
        suddenMoodChanges: 26,
        notFollowingDirections: 27,
        disruptiveBehavior: 28
      };

      // Loop through each field in the mapping
      Object.entries(fieldMapping).forEach(([field, index]) => {
        if (report.residentBehaviorPerformance[field]) {
          newResidentChecked[index][0] = report.residentBehaviorPerformance[field].shift1 || false;
          newResidentChecked[index][1] = report.residentBehaviorPerformance[field].shift2 || false;
          newResidentChecked[index][2] = report.residentBehaviorPerformance[field].shift3 || false;
        }
      });

      setResidentChecked(newResidentChecked);
    }

    // Populate recreational/therapeutic activity checkboxes and radios
    if (report.recTherapeuticActivity) {

      // Set checkboxes
      const newRecChecked = initCheckState(labels.recTherapeutic.slice(1));

      if (report.recTherapeuticActivity.activityExerciseTrainer) {
        newRecChecked[0][0] = report.recTherapeuticActivity.activityExerciseTrainer.shift1 || false;
        newRecChecked[0][1] = report.recTherapeuticActivity.activityExerciseTrainer.shift2 || false;
        newRecChecked[0][2] = report.recTherapeuticActivity.activityExerciseTrainer.shift3 || false;
      }

      if (report.recTherapeuticActivity.whyTherapeutic) {
        newRecChecked[3][0] = report.recTherapeuticActivity.whyTherapeutic.shift1 || false;
        newRecChecked[3][1] = report.recTherapeuticActivity.whyTherapeutic.shift2 || false;
        newRecChecked[3][2] = report.recTherapeuticActivity.whyTherapeutic.shift3 || false;
      }

      if (report.recTherapeuticActivity.physicalFitnessPeer) {
        newRecChecked[4][0] = report.recTherapeuticActivity.physicalFitnessPeer.shift1 || false;
        newRecChecked[4][1] = report.recTherapeuticActivity.physicalFitnessPeer.shift2 || false;
        newRecChecked[4][2] = report.recTherapeuticActivity.physicalFitnessPeer.shift3 || false;
      }

      setRecChecked(newRecChecked);

      // Set radio buttons
      const newRecActivityRadios = [
        ["", "", ""],
        ["", "", ""]
      ];

      if (report.recTherapeuticActivity.participation) {
        newRecActivityRadios[0][0] = report.recTherapeuticActivity.participation.shift1 || "";
        newRecActivityRadios[0][1] = report.recTherapeuticActivity.participation.shift2 || "";
        newRecActivityRadios[0][2] = report.recTherapeuticActivity.participation.shift3 || "";
      }

      if (report.recTherapeuticActivity.peerInteraction) {
        newRecActivityRadios[1][0] = report.recTherapeuticActivity.peerInteraction.shift1 || "";
        newRecActivityRadios[1][1] = report.recTherapeuticActivity.peerInteraction.shift2 || "";
        newRecActivityRadios[1][2] = report.recTherapeuticActivity.peerInteraction.shift3 || "";
      }

      setRecActivityRadios(newRecActivityRadios);
    }

    // Populate timeline
    if (report.timeline && Array.isArray(report.timeline)) {
      const newTimeline = labels.timeTable.map(() => Array(3).fill(""));

      report.timeline.forEach((entry, index) => {
        if (index < newTimeline.length) {
          newTimeline[index][0] = entry.shift1 || "";
          newTimeline[index][1] = entry.shift2 || "";
          newTimeline[index][2] = entry.shift3 || "";
        }
      });

      setTimeline(newTimeline);
    }
  }

  // Debug log for props and state
  useEffect(() => {
    // Skip this effect if the form has been saved
    if (formSavedRef.current) {
      return;
    }

    if (valuesSet && propFormData) {
      // Set form data when propFormData changes
      setFormData(prev => {

        // Create a client object for the dropdown
        let clientSelectedValue = "";
        if (propFormData.child) {
          const clientObj = {
            _id: propFormData.child.childId,
            childMeta_name: propFormData.childMeta_name || propFormData.child.name
          };
          clientSelectedValue = JSON.stringify(clientObj);
        }

        return {
          ...prev,
          ...propFormData,
          childSelected: true,
          clientSelectedValue
        };
      });

      // Update other state values as needed
      if (propFormData.shiftSummary) {
        setShiftSummary(propFormData.shiftSummary);
      }

      if (propFormData.clothingDescription) {
        setClothingDescription(propFormData.clothingDescription);
      }

      if (propFormData.shiftCount === 2 || propFormData.shiftCount === 3) {
        setShiftCount(propFormData.shiftCount);
      }

      loadSections(propFormData);
    }
    // Runs when the report changes; loadSections only calls state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valuesSet, propFormData]);

  const handleFieldInputDate = (event) => {
    const value = event?.target?.value || "";
    const id = event?.target?.id;
    if (id) setFormData((prev) => ({ ...prev, [id]: value ? `${value}:00.000Z` : "" }));
  };

  const handleClientSelect = (event) => {
    const value = event.target.value;
    if (value) {
      const client = JSON.parse(value);
      setFormData(prev => ({
        ...prev,
        clientId: client._id,
        child: { childId: client._id, name: client.childMeta_name },
        childSelected: true,
        clientSelectedValue: value,
        childMeta_name: client.childMeta_name,  // ✅ add this
      }));

      // fetchLatestReportForClient(client._id);
    } else {
      setFormData(prev => ({
        ...prev,
        clientId: "",
        child: null,
        childSelected: false,
        clientSelectedValue: "",
      }));
    }
  };

  const initCheckState = (rows) => {
    if (!rows || !Array.isArray(rows)) {
      return [];
    }
    return rows.map(() => Array(3).fill(false));
  };
  const toggleCheck = (setFn) => (rowIndex, colIndex) =>
    setFn((prev) => {
      const updated = [...prev];
      updated[rowIndex][colIndex] = !updated[rowIndex][colIndex];
      return updated;
    });


  // Initialize state with safe defaults
  const [checked, setChecked] = useState(() => {
    try {
      return initCheckState(labels.levelOfPrecaution.slice(1));
    } catch (e) {
      return [];
    }
  });

  const [hygieneChecked, setHygieneChecked] = useState(() => {
    try {
      return initCheckState(labels.hygiene.slice(1));
    } catch (e) {
      return [];
    }
  });

  const [dailyChoresChecked, setDailyChoresChecked] = useState(() => {
    try {
      return initCheckState(labels.dailyChores.slice(1));
    } catch (e) {
      return [];
    }
  });

  const [medicationChecked, setMedicationChecked] = useState(() => {
    try {
      return initCheckState(labels.medicationCompliance.slice(1));
    } catch (e) {
      return [];
    }
  });

  const [residentChecked, setResidentChecked] = useState(() => {
    try {
      return initCheckState(labels.residentBehavior.slice(1));
    } catch (e) {
      return [];
    }
  });

  const [recChecked, setRecChecked] = useState(() => {
    try {
      return initCheckState(labels.recTherapeutic.slice(1));
    } catch (e) {
      return [];
    }
  });

  const [staffInterventionChecked, setStaffInterventionChecked] = useState(() => {
    try {
      return initCheckState(labels.staffIntervention.slice(1));
    } catch (e) {
      return [];
    }
  });

  const [timeline, setTimeline] = useState(() => {
    try {
      if (!labels.timeTable || !Array.isArray(labels.timeTable)) {
        return [];
      }
      return labels.timeTable.map(() => Array(3).fill(""));
    } catch (e) {
      return [];
    }
  });

  const [dailyIntake, setDailyIntake] = useState(() => {
    try {
      if (!labels.dailyIntake || !Array.isArray(labels.dailyIntake)) {
        return [];
      }
      return labels.dailyIntake.slice(1).map(() => Array(3).fill(""));
    } catch (e) {
      return [];
    }
  });
  const dailyIntakeOptions = ["Yes", "Refused"];
  const handleDailyIntakeChange = (rowIndex, colIndex, value) => {
    setDailyIntake((prev) => {
      const updated = [...prev];
      updated[rowIndex][colIndex] = value || "";
      return updated;
    });
  };

  const [recActivityRadios, setRecActivityRadios] = useState([
    ["", "", ""],
    ["", "", ""]
  ]);

  const handleRecActivityChange = (rowKey, colIndex, value) => {
    setRecActivityRadios((prev) => {
      const updated = [...prev];
      updated[rowKey][colIndex] = value;
      return updated;
    });
  };

  const toggleLevelOfPrecaution = toggleCheck(setChecked);
  const toggleHygieneCheck = toggleCheck(setHygieneChecked);
  const toggleDailyChoresCheck = toggleCheck(setDailyChoresChecked);
  const toggleMedicationCheck = toggleCheck(setMedicationChecked);
  const toggleResidentCheck = toggleCheck(setResidentChecked);

  // Display-only grouping of the resident behavior rows. The stored data (residentChecked and the
  // residentBehaviorPerformance keys) is unchanged; each group just maps its rows back to the original indexes.
  const RESIDENT_BEHAVIOR_GROUPS = [
    {
      title: "POSITIVE",
      rows: [
        "Receptive to information from staff & peers:",
        "Enthusiastic and helpful to others:",
        "Identifies potential solutions for problem solving:",
        "Participates well in group/activities:",
        "Follows instructions well:",
      ],
    },
    {
      title: "NEGATIVE",
      rows: [
        "Destruction of property:",
        "Physical Aggression towards others:",
        "Temper Outburst:",
        "Non-Compliance with program/house rules:",
        "Sexual Misconduct:",
        "Limited Eye Contact:",
        "Inappropriate Behavior Conversation:",
        "Self-injurious behavior:",
        "Stealing:",
        "Disruptive Behavior:",
      ],
    },
    {
      title: "INTERACTIONS",
      rows: [
        "Refuse to Process with Staff:",
        "Verbal Aggression towards peers:",
        "Verbal aggression towards staff:",
        "Isolation:",
        "Bullies/Mean to others:",
        "Peer Interaction Issues:",
        "Cursing/Profanity:",
        "Acts Fearful:",
        "Demanding for Attention:",
        "Lies/Manipulation:",
        "Passive Aggressive:",
        "Agitates others:",
        "Sudden Mood Changes:",
        "Not Following Directions:",
      ],
    },
  ];
  const residentBehaviorSections = RESIDENT_BEHAVIOR_GROUPS.map((group, groupIdx) => {
    // index into residentChecked (labels.residentBehavior minus its header row)
    const indexes = group.rows.map((row) => labels.residentBehavior.indexOf(row) - 1);
    return {
      labels: [`RESIDENT BEHAVIOR PERFORMANCE - ${group.title}:`, ...group.rows],
      checkState: indexes.map((i) => residentChecked[i]),
      toggleFn: (rowIndex, colIndex) => toggleResidentCheck(indexes[rowIndex], colIndex),
      showSirReminder: groupIdx === RESIDENT_BEHAVIOR_GROUPS.length - 1,
    };
  });

  // Indexes into residentChecked (labels.residentBehavior minus header) of behaviors that require a serious incident report
  const SIR_BEHAVIOR_INDEXES = [5, 6, 11, 15, 24, 28];
  const sirBehaviorsSelected = SIR_BEHAVIOR_INDEXES
    .filter((i) => residentChecked[i] && residentChecked[i].some(Boolean))
    .map((i) => labels.residentBehavior[i + 1].replace(/:$/, ""));

  // Scoped to the logged-in user's own reports for the current shift - SIRs aren't shared across shifts, so each
  // shift files its own, even when the same person works more than one. "none" = no SIR from this user for this
  // child/day/shift, "draft" = they started one but haven't completed it, "done" = they completed one,
  // "unknown" = couldn't check (treated like "none" so the reminder is never silently dropped)
  const [sirStatus, setSirStatus] = useState("unknown");
  const sirDraftRef = useRef(null); // this user's newest not-completed report found by the last fetchSirStatus()
  const sirChildId = formData.clientId || (formData.child && formData.child.childId) || "";
  const sirHomeId = propUserObj?.homeId || userObj?.homeId;
  // Blank on a new form (the server defaults it to now), so fall back to today's local date, which is how createDate values are stored
  const sirDay = (
    formData.createDate || new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString()
  ).slice(0, 10);

  const fetchSirStatus = async () => {
    sirDraftRef.current = null;
    if (!sirHomeId || !sirChildId || !sirDay) return "unknown";
    try {
      // The server does the child/day lookup, so the response stays small however much incident history the home has
      const { data } = await axios.get(
        `/api/seriousIncidentReport/status/${sirHomeId}/${sirChildId}/${sirDay}?shift=${currentShift}`
      );
      sirDraftRef.current = data.draft || null;
      return data.status === "done" || data.status === "draft" ? data.status : "none";
    } catch (e) {
      return "unknown";
    }
  };

  const needsSirCheck = sirBehaviorsSelected.length > 0;
  useEffect(() => {
    if (!needsSirCheck) return;
    let cancelled = false;
    fetchSirStatus().then((status) => {
      if (!cancelled) setSirStatus(status);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsSirCheck, sirChildId, sirHomeId, sirDay, currentShift]);
  const toggleRecCheck = toggleCheck(setRecChecked);
  const toggleStaffInterventionCheck = toggleCheck(setStaffInterventionChecked);

  const sigRefs = useRef([null, null, null]);

  // Whether a signature pad has nothing on it. signature_pad 2.x's isEmpty()
  // alone isn't enough: fromData() - what "Set Signature" uses to load the
  // user's profile signature, which is stored as point data - redraws the
  // strokes but never clears the pad's internal empty flag, so isEmpty()
  // stays true for a visibly signed pad. Its point data (toData()) is set,
  // though, so a pad only counts as blank when both say so.
  const isPadBlank = (pad) => {
    if (!pad) return true;
    const data = typeof pad.toData === "function" ? pad.toData() : null;
    const hasPointData = Array.isArray(data) && data.length > 0;
    return typeof pad.isEmpty === "function" && pad.isEmpty() && !hasPointData;
  };

  // Helper function to check if an individual signature is valid
  const isSignatureValid = (idx) => {
    // Check if we have a saved signature in propFormData
    const hasSavedSignature = propFormData?.signatureSection?.signatures?.[idx] &&
      typeof propFormData.signatureSection.signatures[idx] === 'string' &&
      propFormData.signatureSection.signatures[idx].startsWith('data:image/') &&
      propFormData.signatureSection.signatures[idx].length > 100;

    // If we have a saved signature, consider it valid regardless of canvas state
    if (hasSavedSignature) {
      return true;
    }

    // Otherwise check all conditions for a new signature
    return sigRefs.current[idx] &&
      !isPadBlank(sigRefs.current[idx]) &&
      initials[idx] &&
      titles[idx] &&
      selectedShifts[idx];
  };

  // The AM and PM shifts must both be signed before the report can be
  // submitted (the server enforces the same rule); NOC doesn't block it.
  const missingRequiredShifts = () => [0, 1].filter((idx) => !isSignatureValid(idx));
  const hasRequiredSignatures = () => missingRequiredShifts().length === 0;
  const missingSignaturesMessage = () => {
    const missing = missingRequiredShifts().map((idx) => ["AM", "PM"][idx]);
    return missing.length === 2
      ? "The AM and PM shifts must both be signed before submission."
      : `The ${missing[0]} shift must be signed before submission.`;
  };
  // ----- SAVE / SUBMIT -----
  const handleSave = async (action) => {
    try {
      // Validate all signatures are present if submitting

      if (action === "submit" && !hasRequiredSignatures()) {
        alert(`${missingSignaturesMessage()} Each signature needs initials and a title. Please select "Finish Later" to save progress.`);
        return;
      }

      let reportId = formData._id;
      const effectiveHomeId = propUserObj?.homeId || userObj?.homeId;

      // REMOVED: No longer trying to fetch latest draft at all
      // This completely eliminates the API call that was causing issues

      // If we don't have a reportId, always create a new form
      // This applies to both "submit" and "draft" actions
      if (!reportId) {
        console.log("No reportId found, creating new form");
        reportId = undefined; // Explicitly set to undefined to create new form
      }

      const safeEnum = (val) => (val === "" ? undefined : val);

      // Helper function to remove _id fields from objects
      const removeIds = (obj) => {
        if (!obj || typeof obj !== 'object') return obj;

        const newObj = Array.isArray(obj) ? [...obj] : { ...obj };

        if (newObj._id) {
          delete newObj._id;
        }

        Object.keys(newObj).forEach(key => {
          if (typeof newObj[key] === 'object' && newObj[key] !== null) {
            newObj[key] = removeIds(newObj[key]);
          }
        });

        return newObj;
      };

      // Ensure we have valid child data - simplified version
      if (!formData.child || !formData.child.childId) {
        if (formData.clientId) {
          formData.child = {
            childId: formData.clientId,
            name: formData.childMeta_name || "Unknown Child"
          };
        } else {
          alert("Please select a client before saving.");
          return;
        }
      }

      // Ensure childMeta_name is set
      if (!formData.childMeta_name && formData.child && formData.child.name) {
        formData.childMeta_name = formData.child.name;
      }

      const payload = {
        homeId: effectiveHomeId,
        createDate: formData.createDate,
        child: formData.child,
        childMeta_name: formData.childMeta_name || (formData.child && formData.child.name) || "",
        approved: formData.approved,
        shiftCount,
        shiftSummary: removeIds(shiftSummary),
        clothingDescription: removeIds(clothingDescription),
        signatureSection: {
          signatures: sigRefs.current.map((sig, idx) => {
            // A shift that's already signed and saved keeps its stored image
            // as-is, rather than re-reading it back off the canvas - that
            // redraw is async (fromDataURL) and the pad may not be mounted
            // or finished loading yet, which would otherwise save the
            // earlier shift's signature as blank.
            const persisted = formData?.signatureSection?.signatures?.[idx];
            if (typeof persisted === "string" && persisted.startsWith("data:image/") && persisted.length > 100) {
              return persisted;
            }
            if (!sig) return "";
            try {
              // A shown-but-unsigned canvas would otherwise save as a blank image that counts as a signature
              if (isPadBlank(sig)) return "";
              // First try toDataURL directly if it exists
              if (typeof sig.toDataURL === 'function') {
                return sig.toDataURL();
              }

              // Then try getTrimmedCanvas
              if (typeof sig.getTrimmedCanvas === 'function' && sig.getTrimmedCanvas()) {
                return sig.getTrimmedCanvas().toDataURL();
              }

              // Finally try getCanvas as last resort
              if (typeof sig.getCanvas === 'function' && sig.getCanvas()) {
                return sig.getCanvas().toDataURL();
              }

              // If none of the methods work, return empty string
              return "";
            } catch (error) {
              console.error("Error getting signature canvas data:", error);
              return "";
            }
          }),
          initials,
          titles,
          selectedShifts: selectedShifts || ["", "", ""],
        },
        recTherapeuticActivity: removeIds({
          ...mapStaffInitials(initials),
          ...mapRecTherapeuticActivity({
            radiosArr: recActivityRadios,
            checkmarksData: {
              arr: recChecked,
              labels: labels.recTherapeutic.slice(1),
            },
          }),
        }),
        levelOfPrecaution: removeIds({
          ...mapStaffInitials(initials),
          ...mapLevelOfPrecaution(checked),
        }),

        // Debug levelOfPrecaution mapping
        _debug_levelOfPrecaution_before: checked,
        _debug_levelOfPrecaution_after: mapLevelOfPrecaution(checked),
        hygieneCompleted: removeIds({
          ...mapStaffInitials(initials),
          ...mapHygieneCompleted(hygieneChecked),
        }),
        dailyChoresCompleted: removeIds({
          ...mapStaffInitials(initials),
          ...mapDailyChoresCompleted(dailyChoresChecked),
        }),
        medicationCompliance: removeIds({
          ...mapStaffInitials(initials),
          ...mapMedicationCompliance(medicationChecked),
        }),
        dailyIntake: removeIds({
          ...mapStaffInitials(initials),
          ...mapDailyIntake(dailyIntake),
        }),
        staffIntervention: removeIds({
          ...mapStaffInitials(initials),
          ...mapStaffIntervention(staffInterventionChecked),
        }),
        residentBehaviorPerformance: removeIds({
          ...mapStaffInitials(initials),
          ...mapResidentBehaviorPerformance(residentChecked),
        }),
        timeline: removeIds(Array.isArray(labels.timeTable) && Array.isArray(timeline) ?
          mapTimeline(labels.timeTable, timeline) : []),
        submitted: action === "submit",

        formType: "Daily Progress Note Two",
        createdBy: effectiveUserObj?.email || "unknown",
        createdByName: effectiveUserObj ? `${effectiveUserObj.firstName} ${effectiveUserObj.lastName}` : "",
        status: action === "submit" ? "COMPLETED" : "IN_PROGRESS",
        lastEditDate: new Date().toISOString(),
      };

      // Prepare to save the form data

      // Set when this save finds a shift was signed by someone else meanwhile.
      let lockNotice = "";
      if (reportId) {
        // Update existing report
        const { data: updatedReport } = await axios.put(
          `/api/dailyProgressNoteTwo/${effectiveHomeId}/${reportId}`,
          payload
        );

        // Update form data with the response
        setFormData(prev => ({ ...prev, ...updatedReport }));

        // Explicitly preserve all form state to prevent fields from being cleared
        // This ensures the form fields remain populated after saving

        // Preserve simple state variables
        if (updatedReport.shiftSummary) {
          setShiftSummary(updatedReport.shiftSummary);
        }

        if (updatedReport.clothingDescription) {
          setClothingDescription(updatedReport.clothingDescription);
        }

        if (updatedReport.shiftCount === 2 || updatedReport.shiftCount === 3) {
          setShiftCount(updatedReport.shiftCount);
        }

        // Reload every section from what was actually saved. A shift signed
        // by someone else after this form was opened is locked, and the
        // server kept its stored values rather than this form's edits.
        loadSections(updatedReport);
        lockNotice = signedElsewhereNotice(
          payload.signatureSection.signatures,
          updatedReport.signatureSection,
          effectiveUserObj
        );

        // If doUpdateFormDates is provided (from ShowFormContainer), call it
        if (doUpdateFormDates) {
          doUpdateFormDates(updatedReport.createDate, updatedReport.signatureSection);
        }
      } else {
        // Create new report
        const { data: newReport } = await axios.post(
          "/api/dailyProgressNoteTwo",
          { ...payload, clientId: formData.clientId }
        );

        // Store the new _id (and merge the rest of the server response -
        // lastEditDate in particular, so the "Last Updated" field isn't
        // left blank until the next save) so future saves update this report
        setFormData((prev) => ({ ...prev, ...newReport }));

        // Explicitly preserve all form state to prevent fields from being cleared
        // This ensures the form fields remain populated after saving

        // Preserve simple state variables
        if (newReport.shiftSummary) {
          setShiftSummary(newReport.shiftSummary);
        }

        if (newReport.clothingDescription) {
          setClothingDescription(newReport.clothingDescription);
        }

        // We don't need to preserve checkbox states for new reports as they're already set
      }

      // Mark the form as saved to prevent fields from being reset
      formSavedRef.current = true;

      // Show success message
      const savedMessage =
        (action === "submit" ? "Form submitted successfully! Status set to COMPLETED." : "Draft saved successfully!") +
        (lockNotice ? `\n\n${lockNotice}` : "");
      // Re-check at save time so a report filed since the last check isn't nagged about
      const latestSirStatus = sirBehaviorsSelected.length > 0 ? await fetchSirStatus() : "done";
      if (latestSirStatus === "done") {
        alert(savedMessage);
      } else {
        const reminder = `${savedMessage}\n\n${
          latestSirStatus === "draft"
            ? "You started a Serious Incident Report for this child this shift but have not completed it. Please complete it"
            : "A Serious Incident Report must be filed"
        } for: ${sirBehaviorsSelected.join(", ")}.`;
        if (openSeriousIncidentReport) {
          // Browser alerts can't hold a link, so offer to open the pre-filled report from a confirm
          if (window.confirm(`${reminder}\n\nPress OK to open ${latestSirStatus === "draft" ? "your draft" : "the Serious Incident Report now (pre-filled with this child)"}, or Cancel to stay here.`)) {
            openSeriousIncidentReport(sirChildId, sirDraftRef.current, currentShift);
          }
        } else {
          alert(reminder);
        }
      }

      // Return true to indicate success
      return true;
    } catch (err) {
      console.log(err)
      alert(err?.response?.data?.error || "Error saving form.");
      return false;
    }
  };

  const isLocked = !formData.childSelected;

  // A signed shift's column, summary and timeline entries are locked for
  // everyone but admin-level roles (the server enforces the same rule -
  // utils/dailyProgressShiftLock.js). formData, not propFormData, so a
  // signature saved earlier in this session locks its shift straight away.
  const lockedShifts = lockedShiftIndexes(formData?.signatureSection, effectiveUserObj);
  // The banner only names shifts the form is showing (a 2-shift report can
  // still hold an old NOC signature).
  const shownLockedShifts = lockedShifts.filter((i) => i < shiftCount);
  const isShiftLocked = (colIndex) => isLocked || lockedShifts.includes(colIndex);

  // Back-dating an already-saved report is admin/supervisor-only (see
  // utils/applyCreateDateEdit.js server-side) - direct care staff can
  // still set the creation date once, while first creating the report
  // (formData._id not set yet), just not edit it here afterward.
  const isExistingRecord = Boolean(formData._id);
  const createDateLocked = isLocked || (isExistingRecord && !isAdminUser(effectiveUserObj));

  return (
    <Container fluid className="formComp d-flex justify-content-center" style={{ minHeight: "100vh", padding: "40px 0" }}>
      <div style={{ width: "100%", maxWidth: "1000px" }}>
        <div  className="formTitleDiv">
          <div className="text-center mb-4">
            {/* <h3 className="fw-bold mb-0">Saving Home RTC</h3> */}
            <h4 className="formTitle">Daily Progress 2</h4>
          </div>
        </div>

          {/* Date/Time */}
          <div className="form-group logInInputField d-flex justify-content-center">
            <div style={{ width: "650px" }}>
              <label className="control-label">Create Date</label>
              <input
                onChange={handleFieldInputDate}
                id="createDate"
                value={formData.createDate ? formData.createDate.slice(0, -8) : ""}
                className="form-control"
                type="datetime-local"
                style={{ height: "43px", boxSizing: "border-box" }}
                disabled={createDateLocked}
                title={
                  isExistingRecord && !isAdminUser(effectiveUserObj)
                    ? "Only an admin or supervisor can change the creation date after a form has been saved."
                    : undefined
                }
              />
              {formData.createDateEditedBy && (
                <small className="text-muted d-block mt-1">
                  Creation date corrected by {formData.createDateEditedBy}
                  {formData.createDateEditedAt
                    ? ` on ${new Date(formData.createDateEditedAt).toLocaleString()}`
                    : ""}
                  {formData.originalCreateDate
                    ? ` (originally ${new Date(formData.originalCreateDate).toLocaleString()})`
                    : ""}
                </small>
              )}
            </div>
          </div>

          {/* Last Updated */}
          <div className="form-group logInInputField d-flex justify-content-center hide-on-print">
            <div style={{ width: "650px" }}>
              <label className="control-label">Last Updated</label>
              <input
                id="lastEditDate"
                value={formData.lastEditDate ? new Date(formData.lastEditDate).toLocaleString() : ""}
                className="form-control"
                type="text"
                style={{ height: "43px", boxSizing: "border-box" }}
                disabled
                readOnly
              />
            </div>
          </div>

          {/* Child Selector */}
          <div className="form-group logInInputField d-flex justify-content-center">
            <div style={{ width: "650px" }}>
              <label className="control-label">Child's Name</label>
              {valuesSet ? (
                <input
                  type="text"
                  value={formData.childMeta_name || (formData.child && formData.child.name) || ""}
                  className="form-control"
                  disabled
                  style={{ height: "43px", boxSizing: "border-box" }}
                />
              ) : (
                <Form.Control
                  as="select"
                  value={formData.clientSelectedValue || ""}
                  onChange={handleClientSelect}
                  style={{ height: "43px", boxSizing: "border-box" }}
                >
                  <option value="">Select Child</option>
                  {Array.isArray(formData.clients) ? formData.clients.map((client, index) => (
                    <ClientOption key={index} data={client} />
                  )) : null}
                </Form.Control>
              )}
            </div>
          </div>

          {/* Shift Count Toggle */}
          <div className="form-group d-flex justify-content-center">
            <div style={{ width: "650px" }} className="d-flex align-items-center justify-content-between">
              <label className="control-label mb-0">Shift Columns</label>
              <div className="btn-group" role="group" aria-label="Shift column toggle">
                <button
                  type="button"
                  className={shiftCount === 2 ? "darkBtn" : "lightBtn"}
                  style={{ padding: "6px 16px" }}
                  onClick={() => setShiftCount(2)}
                >
                  2 Shifts
                </button>
                <button
                  type="button"
                  className={shiftCount === 3 ? "darkBtn" : "lightBtn"}
                  style={{ padding: "6px 16px", marginLeft: "8px" }}
                  onClick={() => setShiftCount(3)}
                >
                  3 Shifts
                </button>
              </div>
            </div>
          </div>

        {/* Main Form Sections */}
        <Form className="d-flex flex-column align-items-center">
          {shownLockedShifts.length > 0 && (
            <div className="alert alert-info alert-inline hide-on-print" role="status" style={{ width: "650px", marginTop: "12px" }}>
              {joinShiftNames(shownLockedShifts)}{" "}
              {shownLockedShifts.length > 1 ? "shifts have" : "shift has"} been signed, so{" "}
              {shownLockedShifts.length > 1 ? "their" : "its"} entries are locked. Only an admin can change them.
            </div>
          )}
          {[
            // Remove the title prop to prevent it from being passed to ShiftTable
            { labels: labels.levelOfPrecaution, checkState: checked, toggleFn: toggleLevelOfPrecaution },
            { labels: labels.hygiene, checkState: hygieneChecked, toggleFn: toggleHygieneCheck },
            { labels: labels.dailyChores, checkState: dailyChoresChecked, toggleFn: toggleDailyChoresCheck },
            { labels: labels.medicationCompliance, checkState: medicationChecked, toggleFn: toggleMedicationCheck },
            { labels: labels.dailyIntake, checkState: dailyIntake, isRadio: true, options: dailyIntakeOptions, onRadioChange: handleDailyIntakeChange },
            { labels: labels.staffIntervention, checkState: staffInterventionChecked, toggleFn: toggleStaffInterventionCheck },
            ...residentBehaviorSections,
            { labels: labels.recTherapeutic, checkState: recChecked, toggleFn: toggleRecCheck, onRadioChange: handleRecActivityChange },
            { labels: labels.timeTable, checkState: [], toggleFn: null, isRadio: false, }, // New Section
          ].map((section, idx) => (
            <div key={idx} className="d-flex justify-content-center" style={{ width: "100%" }}>
              <div style={{ width: "650px" }}>
                <ShiftTable
                  {...section}
                  onRadioChange={section.onRadioChange}
                  recActivityRadios={recActivityRadios}
                  setRecActivityRadios={setRecActivityRadios}
                  timeline={timeline}
                  setTimeline={setTimeline}
                  isLocked={isLocked}
                  isShiftLocked={isShiftLocked}
                  shiftCount={shiftCount}
                />
                {section.showSirReminder && sirBehaviorsSelected.length > 0 && sirStatus !== "done" && (
                  <div className="alert alert-warning alert-inline" role="alert" style={{ marginTop: "12px" }}>
                    <strong>Reminder:</strong>{" "}
                    {sirStatus === "draft"
                      ? "You started a Serious Incident Report for this child this shift but have not completed it. Please complete it"
                      : "A Serious Incident Report must be filed"}{" "}
                    for the following selected behavior(s): {sirBehaviorsSelected.join(", ")}.
                    {openSeriousIncidentReport && (
                      <div style={{ marginTop: "6px" }}>
                        <button
                          type="button"
                          className="btn btn-link p-0"
                          onClick={() => {
                            if (window.confirm("Leave this form and open the Serious Incident Report? Unsaved changes on this form will be lost.")) {
                              openSeriousIncidentReport(sirChildId, sirDraftRef.current, currentShift);
                            }
                          }}
                        >
                          {sirStatus === "draft" ? "Open your Serious Incident Report draft" : "Go to Serious Incident Report form"}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}

          <ShiftSummary shiftSummary={shiftSummary} setShiftSummary={setShiftSummary} isLocked={isLocked} isShiftLocked={isShiftLocked} shiftCount={shiftCount} />
          <ClothingDescription clothingDescription={clothingDescription} setClothingDescription={setClothingDescription} isLocked={isLocked}/>
          <SignatureSection
            sigRefs={sigRefs}
            initials={initials}
            setInitials={setInitials}
            titles={titles}
            setTitles={setTitles}
            selectedShifts={selectedShifts}
            setSelectedShifts={setSelectedShifts}
            showSignature={showSignature}
            setShowSignature={setShowSignature}
            formData={formData}
            setFormData={setFormData}
            valuesSet={valuesSet}
            propFormData={propFormData}
            isSignatureValid={isSignatureValid}
            hasRequiredSignatures={hasRequiredSignatures}
            missingSignaturesMessage={missingSignaturesMessage}
            effectiveUserObj={effectiveUserObj}
            currentShift={currentShift}
            isLocked={isLocked}
            shiftCount={shiftCount}
          />

          <div className="d-flex justify-content-between" style={{ marginTop: "30px", width: "650px" }}>
            <button
              type="button"
              className="lightBtn"
              style={{ width: "48%" }}
              onClick={() => handleSave("draft")}
              disabled={currentShift === "shift3"}
              title={currentShift === "shift3" ? "Cannot save as draft in NOC shift" : "Save form to finish later"}
            >
              Finish Later
            </button>
            <button
              type="button"
              className="darkBtn"
              style={{ width: "48%" }}
              onClick={() => handleSave("submit")}
              title={
                !hasRequiredSignatures()
                  ? missingSignaturesMessage()
                  : "Submit form"
              }
            >
              Submit
            </button>
          </div>
        </Form>
      </div>
    </Container>
  );
};

// ---- ShiftTable ----
const ShiftTable = ({ labels, checkState, toggleFn, isRadio = false, options = [], onRadioChange, recActivityRadios, setRecActivityRadios, timeline, setTimeline, isLocked, isShiftLocked, shiftCount = 3 }) => {
  // Per column: locked when the whole form is (no child yet) or that shift
  // is signed.
  const columnLocked = (colIndex) => (isShiftLocked ? isShiftLocked(colIndex) : isLocked);
  const visibleShifts = shiftCount === 2 ? 2 : 3;
  const rowRefs = useRef([]);
  const [rowHeights, setRowHeights] = useState([]);

  useLayoutEffect(() => {
    if (rowRefs.current.length) {
      const heights = rowRefs.current.map((row) => (row ? row.getBoundingClientRect().height : 43));
      setRowHeights(heights);
    }
  }, []);

  const recCheckmarkLabels = [
    "Activity Exercise with trainer/Interactive games:",
    "Why is this activity therapeutic for this resident?",
    "Physical/Fitness Peer Interaction:",
  ];

  return (
    <div style={{ marginTop: "20px", width: "100%" }}>
      {/* Header */}
      <div className="d-flex">
        <div
          style={{
            width: "260px",
            minHeight: "43px",
            textAlign: "center",
            fontWeight: "600",
            lineHeight: "1.2",
            border: "1px solid #ccc",
            backgroundColor: "#e9ecef",
            boxSizing: "border-box",
            padding: "5px",
            wordBreak: "break-word",
          }}
        >
          SHIFTS
        </div>
        {["1st", "2nd", "3rd"].slice(0, visibleShifts).map((shift, i) => (
          <div
            key={i}
            style={{
              width: BOX_WIDTH,
              minHeight: "43px",
              textAlign: "center",
              fontWeight: "600",
              lineHeight: "1.2",
              border: "1px solid #ccc",
              backgroundColor: "#e9ecef",
              boxSizing: "border-box",
              padding: "5px",
            }}
          >
            {shift}
          </div>
        ))}
      </div>

      {/* Rows */}
      {Array.isArray(labels) ? labels.map((label, rowIndex) => {
        const rowHeight = rowHeights[rowIndex] || 43;
        let inputType = "checkmark";

        // ---- Determine input type ----
        if (labels[0] === "9:00PM") {
          // Time Table section
          inputType = "text";
        }
        else if (rowIndex === 0) {
          // Header rows should be plain text, not input fields
          inputType = "header";
        } else if (labels[0] === "RECREATIONAL/THERAPEUTIC ACTIVITY:") {
          // Recreational/Therapeutic Activity section
          if (["Participation:", "Peer Interaction:"].includes(label)) {
            inputType = "radio";
          } else if (recCheckmarkLabels.includes(label)) {
            inputType = "checkmark";
          }
        } else if (isRadio) {
          inputType = "radio";
        }

        return (
          <div key={rowIndex} className="d-flex" ref={(el) => (rowRefs.current[rowIndex] = el)}>
            {/* Label */}
            <div
              style={{
                width: "260px",
                minHeight: rowHeight,
                padding: "5px 10px",
                fontWeight: "600",
                border: "1px solid #ccc",
                backgroundColor: "#f8f9fa",
                display: "flex",
                alignItems: "center",
                wordBreak: "break-word",
              }}
            >
              {label}
            </div>

            {/* Cells */}
            {Array.from({ length: visibleShifts }).map((_, colIndex) => {
              const cellLocked = columnLocked(colIndex);
              const sharedStyle = {
                width: BOX_WIDTH,
                height: rowHeight,
                padding: "5px 8px",
                border: "1px solid #ccc",
                textAlign: "center",
                boxSizing: "border-box",
              };

              if (inputType === "header") {
                // For header rows, render empty cells for all columns
                // This prevents the section title from appearing in the "1st" column
                return (
                  <div
                    key={colIndex}
                    style={{
                      ...sharedStyle,
                      backgroundColor: "#e9ecef",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {/* Intentionally left empty */}
                  </div>
                );
              } else if (inputType === "text") {
                if (labels[0] === "9:00PM") {
                  return (
                    <input
                      disabled={cellLocked}
                      key={colIndex}
                      type="text"
                      style={sharedStyle}
                      value={timeline[rowIndex]?.[colIndex] || ""}
                      onChange={(e) => {
                        if(cellLocked) return;
                        const val = e.target.value;
                        setTimeline((prev) => {
                          const updated = [...prev];
                          updated[rowIndex] = [...(updated[rowIndex] || [])];
                          updated[rowIndex][colIndex] = val;
                          return updated;
                        });
                      }}
                    />
                  );
                }
                return <input key={colIndex} type="text" style={sharedStyle} />;
              }

              if (inputType === "radio") {
                // For Daily Intake
                if (labels[0] === "DAILY INTAKE") {
                  const intakeRowIndex = rowIndex - 1; // subtract 1 because first row is header
                  return (
                    <select
                      disabled={cellLocked}
                      key={colIndex}
                      value={checkState[intakeRowIndex]?.[colIndex] || ""}
                      onChange={(e) => {
                        if(cellLocked) return; 
                        onRadioChange(intakeRowIndex, colIndex, e.target.value)}}
                      style={{ ...sharedStyle, backgroundColor: "#fff" }}
                    >
                      <option value="">Select</option>
                      {options.map((opt, i) => (
                        <option key={i} value={opt}>{opt}</option>
                      ))}
                    </select>
                  );
                }

                // For Recreational Activity (Participation/Peer Interaction)
                const radioOptions =
                  label === "Participation:" ? ["Yes", "No", "Prompting"]
                    : label === "Peer Interaction:" ? ["Excellent", "Good", "Poor"]
                      : options;

                let valueArray, setterFn;
                if (labels[0] === "RECREATIONAL/THERAPEUTIC ACTIVITY:") {
                  if (label === "Participation:") {
                    valueArray = recActivityRadios[0];
                    setterFn = (colIndex, val) => {
                      setRecActivityRadios((prev) => {
                        const updated = [...prev];
                        updated[0][colIndex] = val;
                        return updated;
                      });
                    };
                  } else if (label === "Peer Interaction:") {
                    valueArray = recActivityRadios[1];
                    setterFn = (colIndex, val) => {
                      setRecActivityRadios((prev) => {
                        const updated = [...prev];
                        updated[1][colIndex] = val;
                        return updated;
                      });
                    };
                  }
                }

                return (
                  <select
                    disabled={cellLocked}
                    key={colIndex}
                    value={valueArray?.[colIndex] || ""}
                    onChange={(e) => {
                      if(cellLocked) return;
                      setterFn && setterFn(colIndex, e.target.value)}}
                    style={{ ...sharedStyle, backgroundColor: "#fff" }}
                  >
                    <option value="">Select</option>
                    {radioOptions.map((opt, i) => (
                      <option key={i} value={opt}>{opt}</option>
                    ))}
                  </select>
                );
              }

              // Default checkmark
              const isChecked = checkState[rowIndex - 1]?.[colIndex] || false;
              return (
                <div
                  key={colIndex}
                  onClick={() => { if (cellLocked) return; toggleFn && toggleFn(rowIndex - 1, colIndex)}}
                  style={{
                    ...sharedStyle,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: cellLocked ? "not-allowed" : "pointer",
                    opacity: cellLocked ? 0.5 : 1,
                    backgroundColor: isChecked ? "#d4edda" : "#fff",
                    fontSize: "18px",
                  }}
                >
                  {isChecked ? "✔️" : ""}
                </div>
              );
            })}
          </div>
        );
      }) : null}
    </div>
  );
};

// ---- ShiftSummary ----
const ShiftSummary = ({ shiftSummary, setShiftSummary, isLocked, isShiftLocked, shiftCount = 3 }) => {
  const shiftKeys = { "1st": "shift1", "2nd": "shift2", "3rd": "shift3" };
  const visibleShifts = shiftCount === 2 ? 2 : 3;
  return (
    <div className="d-flex justify-content-center" style={{ width: "100%" }}>
      <div style={{ border: "1px solid #ccc", borderRadius: "4px", padding: "15px", width: "650px", backgroundColor: "#f8f9fa", marginTop: "20px" }}>
        <div style={{ fontWeight: "600", fontSize: "16px", marginBottom: "10px", textAlign: "center" }}>Shift Summary</div>
        {["1st", "2nd", "3rd"].slice(0, visibleShifts).map((shift, colIndex) => {
          const summaryLocked = isShiftLocked ? isShiftLocked(colIndex) : isLocked;
          return (
          <div key={shift} style={{ marginBottom: "10px" }}>
            <label style={{ fontWeight: "500", marginBottom: "5px" }}>{shift} Shift:</label>
            <textarea 
              row={2} 
              style={{resize:"vertical", minHeight:"60px"}} 
              className="form-control" 
              value={shiftSummary ? shiftSummary[shiftKeys[shift]] || "" : ""} 
              disabled={summaryLocked}
              onChange={(e) => {
                if (summaryLocked) return;
                const val = e?.target?.value || "";
                setShiftSummary((prev) => ({ ...(prev || { shift1: "", shift2: "", shift3: "" }), [shiftKeys[shift]]: val }));
              }} 
            />
          </div>
          );
        })}
      </div>
    </div>
  );
};

// ---- ClothingDescription ----
const ClothingDescription = ({ clothingDescription, setClothingDescription, isLocked }) => (
  <div className="d-flex justify-content-center" style={{ width: "100%" }}>
    <div style={{ border: "1px solid #ccc", borderRadius: "4px", padding: "15px", width: "650px", backgroundColor: "#f8f9fa", marginTop: "20px" }}>
      <div style={{ fontWeight: "600", fontSize: "16px", marginBottom: "10px", textAlign: "center" }}>Clothing Description</div>
      {clothingDescription && typeof clothingDescription === 'object' ?
        Object.keys(clothingDescription)
          // Filter out _id field to prevent it from showing in the UI
          .filter(key => key !== '_id')
          .map((key) => (
            <div key={key} style={{ marginBottom: "10px" }}>
              <label style={{ fontWeight: "500", marginBottom: "5px" }}>{key.replace(/([A-Z])/g, " $1").toLocaleLowerCase()}</label>
              <input 
                type="text" 
                className="form-control" 
                value={clothingDescription ? clothingDescription[key] || "" : ""} 
                disabled={isLocked}
                onChange={(e) => {
                  if(isLocked) return;
                  const val = e?.target?.value || "";
                  setClothingDescription((prev) => ({ ...(prev || {}), [key]: val }));
                }} 
              />
            </div>
          )) : null}
    </div>
  </div>
);

// ---- SignatureSection ----
const SignatureSection = ({
  sigRefs,
  initials,
  setInitials,
  titles,
  setTitles,
  selectedShifts,
  setSelectedShifts,
  showSignature,
  setShowSignature,
  formData,
  setFormData,
  valuesSet,
  propFormData,
  isSignatureValid,
  hasRequiredSignatures,
  missingSignaturesMessage,
  effectiveUserObj,
  currentShift,
  isLocked,
  shiftCount = 3
}) => {
  // Use the currentShift prop passed from parent component

  // Log component props on mount

  // Component initialization
  useEffect(() => {
    // Initialize component
  }, []);

  // Map shift names to their corresponding indices
  const shiftMap = {
    "shift1": 0, // AM shift
    "shift2": 1, // PM shift
    "shift3": 2  // NOC shift
  };

  // Get current user's shift index
  const currentShiftIndex = shiftMap[currentShift] || 0;

  // Check for user signature availability
  useEffect(() => {
    // Signature validation happens silently
  }, []);

  // Function to fetch user signature from API
  const fetchUserSignature = async (idx) => {
    if (!effectiveUserObj || !effectiveUserObj.email || !effectiveUserObj.homeId) {
      return false;
    }

    try {
      const { data: userData } = await GetUserSig(effectiveUserObj.email, effectiveUserObj.homeId);

      if (userData && userData.signature && sigRefs.current[idx]) {
        return new Promise((resolve) => {
          // Set a small timeout to ensure the canvas is fully rendered
          setTimeout(() => {
            try {
              if (typeof userData.signature === 'string' && userData.signature.startsWith('data:')) {
                sigRefs.current[idx].fromDataURL(userData.signature);
              } else {
                sigRefs.current[idx].fromData(userData.signature);
              }

              // Check if signature is empty after loading
              const isEmpty = sigRefs.current[idx].isEmpty();
              resolve(!isEmpty);
            } catch (error) {
              resolve(false);
            }
          }, 200);
        });
      } else {
        return false;
      }
    } catch (error) {
      return false;
    }
  };

  // Function to toggle signature dropdown
  const toggleSignature = async (idx) => {
    const newShowSignature = [...showSignature];
    newShowSignature[idx] = !newShowSignature[idx];
    setShowSignature(newShowSignature);

    // Update selectedShifts when toggling signature
    const newSelectedShifts = [...selectedShifts];
    if (newShowSignature[idx]) {
      // Set the shift value based on index
      newSelectedShifts[idx] = idx === 0 ? "AM" : idx === 1 ? "PM" : "NOC";

      // Always set the title immediately when showing signature
      if (effectiveUserObj?.jobTitle) {
        const newTitles = [...titles];
        newTitles[idx] = effectiveUserObj?.jobTitle;
        setTitles(newTitles);
      }
    } else {
      // Clear the shift value if hiding signature
      newSelectedShifts[idx] = "";
    }
    setSelectedShifts(newSelectedShifts);

    // If showing signature, try to load it
    if (newShowSignature[idx] && sigRefs.current[idx]) {
      // Set initials from user's name if available
      if (effectiveUserObj && effectiveUserObj.firstName && effectiveUserObj.lastName) {
        const newInitials = [...initials];
        if (!newInitials[idx]) {
          newInitials[idx] = effectiveUserObj.firstName.charAt(0) + effectiveUserObj.lastName.charAt(0);
          setInitials(newInitials);
        }
      }

      // Always set the title from effectiveUserObj?.jobTitle if available
      if (effectiveUserObj?.jobTitle) {
        const newTitles = [...titles];
        newTitles[idx] = effectiveUserObj?.jobTitle;
        setTitles(newTitles);
      }
    }
  };

  // Function to clear signature
  const clearSignature = (idx) => {
    if (sigRefs.current[idx]) {
      sigRefs.current[idx].clear();
    }

    // Clear initials and title for this signature
    const newInitials = [...initials];
    newInitials[idx] = "";
    setInitials(newInitials);

    const newTitles = [...titles];
    newTitles[idx] = "";
    setTitles(newTitles);

    // Reset shift selection
    const newSelectedShifts = [...selectedShifts];
    newSelectedShifts[idx] = "";
    setSelectedShifts(newSelectedShifts);

    // Hide signature canvas
    const newShowSignature = [...showSignature];
    newShowSignature[idx] = false;
    setShowSignature(newShowSignature);
  };

  // Load user signature when component mounts or effectiveUserObj changes - with fixed dependencies
  useEffect(() => {
    // Only run this effect if effectiveUserObj exists and there's at least one visible signature
    if (!effectiveUserObj || !showSignature.some(isShown => isShown)) return;

    // Use a single timeout to prevent performance issues
    const timer = setTimeout(() => {
      // For each visible signature dropdown, try to load the user's signature
      showSignature.forEach((isShown, idx) => {
        if (isShown && effectiveUserObj && sigRefs.current[idx]) {
          // Set the title from effectiveUserObj?.jobTitle if available
          if (effectiveUserObj?.jobTitle) {
            const newTitles = [...titles];
            newTitles[idx] = effectiveUserObj?.jobTitle;
            setTitles(newTitles);
          }

          // Try loading from effectiveUserObj signature if available
          if (effectiveUserObj.signature && typeof effectiveUserObj.signature === 'string') {
            try {
              if (effectiveUserObj.signature.startsWith('data:')) {
                sigRefs.current[idx].fromDataURL(effectiveUserObj.signature);
              } else {
                sigRefs.current[idx].fromData(effectiveUserObj.signature);
              }
            } catch (error) {
              // Silently handle signature loading errors
            }
          }
        }
      });
    }, 300);

    return () => clearTimeout(timer);
  }, [effectiveUserObj, showSignature, titles]); // Added titles to dependencies

  // Ref to track if we've already updated signature values
  const updatedRef = useRef(false);

  // Load saved signatures from form data
  useEffect(() => {
    // Skip if no form data or signature section
    if (!valuesSet || !propFormData || !propFormData.signatureSection) return;

    // Skip if we've already updated
    if (updatedRef.current) return;

    const { signatures, selectedShifts: savedShifts, initials: savedInitials, titles: savedTitles } = propFormData.signatureSection;

    // Handle signature visibility updates
    if (signatures && Array.isArray(signatures)) {
      const newShowSignature = [...showSignature];
      let showSignatureUpdated = false;

      signatures.forEach((sig, idx) => {
        if (sig && !newShowSignature[idx]) {
          newShowSignature[idx] = true;
          showSignatureUpdated = true;
        }
      });

      if (showSignatureUpdated) {
        setShowSignature(newShowSignature);
      }
    }

    // Load saved shift selections
    if (savedShifts && Array.isArray(savedShifts)) {
      setSelectedShifts(savedShifts);
    }

    // Load saved initials
    if (savedInitials && Array.isArray(savedInitials)) {
      setInitials(savedInitials);
    }

    // Load saved titles
    if (savedTitles && Array.isArray(savedTitles)) {
      setTitles(savedTitles);
    }

    // Load saved signatures
    if (signatures && Array.isArray(signatures)) {
      const timer = setTimeout(() => {
        signatures.forEach((sig, idx) => {
          if (sig && typeof sig === 'string' && sig.startsWith('data:') && sigRefs.current[idx]) {
            try {
              sigRefs.current[idx].fromDataURL(sig);
            } catch (error) {
              // Silently handle signature loading errors
            }
          }
        });
        // Mark as updated to prevent infinite loop
        updatedRef.current = true;
      }, 300);

      return () => clearTimeout(timer);
    }

    // Mark as updated to prevent infinite loop
    updatedRef.current = true;
  }, [valuesSet, propFormData]); // Remove dependencies that cause loops

  // Shift labels
  const visibleShifts = shiftCount === 2 ? 2 : 3;
  const shiftLabels = ["1st", "2nd", "3rd"].slice(0, visibleShifts);

  // How many shifts this form had at the moment it was FIRST marked
  // COMPLETED - not formData.shiftCount, which is the live/current count
  // and changes when someone flips a completed 2-shift form to 3 shifts.
  // Saving that newly-added 3rd shift's signature sends the new
  // shiftCount to the server, whose response gets merged back into
  // formData (see handleSave) - if this read formData.shiftCount, the
  // very save that captures shift 3's signature would immediately
  // re-lock it, since shiftCount would already be 3 by the time this next
  // renders. completedShiftCount is set once by the server and never
  // changed again afterward (see the model's schema comment), so it
  // stays a reliable historical marker across saves and reloads.
  // Falls back to shiftCount for legacy records saved before
  // completedShiftCount existed, which never got it persisted at all.
  const savedShiftCount =
    (formData?.completedShiftCount ?? formData?.shiftCount) === 2 ? 2 : 3;

  // Whether shift slot idx already has a real, persisted signature image.
  // Reads formData, not propFormData: formData starts as a copy of
  // propFormData but also gets the server's response merged into it after
  // every save (see handleSave's setFormData(prev => ({...prev,
  // ...updatedReport}))), while propFormData itself is never refreshed
  // after the initial load (the parent only pushes createDate/
  // lastEditDate back down via doUpdateFormDates). Checking propFormData
  // here would mean a signature saved earlier in this same session -
  // e.g. NOC, signed after the report was already COMPLETED - reads as
  // still unsigned until the page is reloaded, leaving it wrongly
  // unlocked and overwritable in the meantime.
  const hasPersistedSignature = (idx) =>
    !!(formData?.signatureSection?.signatures?.[idx] &&
      typeof formData.signatureSection.signatures[idx] === 'string' &&
      formData.signatureSection.signatures[idx].startsWith('data:image/') &&
      formData.signatureSection.signatures[idx].length > 100);

  // A shift slot is locked by completion only once it's actually been
  // signed. NOC (idx 2) is optional at submission time (only AM/PM are
  // required), so a report can become COMPLETED with NOC still blank -
  // locking that slot just because the report as a whole is done would
  // permanently shut out the NOC shift's own signer, even though nobody
  // ever signed it. The same reasoning also covers a shift newly revealed
  // by a shiftCount change after completion: it's unsigned too, so it
  // stays open here without needing separate tracking.
  const isShiftLockedByCompletion = (idx) =>
    formData.status === "COMPLETED" && hasPersistedSignature(idx);

  // Debug form status - removed to prevent excessive logging
  return (
    <div className="d-flex justify-content-center" style={{ width: "100%" }}>
      <div style={{ border: "1px solid #ccc", borderRadius: "4px", padding: "15px", width: "650px", backgroundColor: "#f8f9fa", marginTop: "20px" }}>
        <div style={{ fontWeight: "600", fontSize: "16px", marginBottom: "10px", textAlign: "center" }}>
          Signature {formData.status === "COMPLETED" ? "(Form Completed)" : ""}
          {formData.status === "COMPLETED" && shiftCount > savedShiftCount && (
            <div style={{ fontSize: "14px", color: "#b45309", marginTop: "5px" }}>
              A shift was added after this form was completed - its signature is still open below.
            </div>
          )}
          {formData.status !== "COMPLETED" && (
            <div style={{ fontSize: "14px", color: hasRequiredSignatures() ? "green" : "red", marginTop: "5px" }}>
              {hasRequiredSignatures()
                ? "✓ Ready for submission - the AM and PM shifts are signed"
                : `⚠️ ${missingSignaturesMessage()}`}
            </div>
          )}
        </div>
        {/* All shifts side by side; columns wrap onto extra lines only when the screen is too narrow */}
        <div className="d-flex flex-wrap" style={{ gap: "12px" }}>
        {shiftLabels.map((shiftLabel, idx) => (
          <div key={idx} style={{ flex: "1 1 190px", minWidth: "190px" }}>
            <div className="d-flex align-items-center flex-wrap mb-2" style={{ gap: "6px" }}>
              <div className="form-check">
                {/* Debug info - removed to prevent excessive logging */}
                <input
                  className="form-check-input"
                  type="checkbox"
                  id={`shift-${idx}`}
                  checked={showSignature[idx]}
                  onChange={() => toggleSignature(idx)}
                  disabled={
                    // Only disable if this specific shift has a valid signature (data URL)
                    hasPersistedSignature(idx) ||
                    // Or if the entire form is completed (unless this shift was only
                    // revealed after the fact by a shiftCount change)
                    isLocked || isShiftLockedByCompletion(idx)
                  }
                />
                <label className="form-check-label" htmlFor={`shift-${idx}`}>
                  {shiftLabel} Shift
                  {formData.status !== "COMPLETED" && typeof isSignatureValid === 'function' && isSignatureValid(idx) && (
                    <span style={{ marginLeft: "5px", color: "green", fontSize: "12px" }}>✓</span>
                  )}
                </label>
              </div>
              {showSignature[idx] && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-danger"
                  onClick={() => clearSignature(idx)}
                  style={{ marginLeft: "auto" }}
                  disabled={
                    // Only disable if this specific shift has a valid signature (data URL)
                    hasPersistedSignature(idx) ||
                    // Or if the entire form is completed (unless this shift was only
                    // revealed after the fact by a shiftCount change)
                     isLocked || isShiftLockedByCompletion(idx)
                  }
                >
                  Clear
                </button>
              )}
            </div>

            {showSignature[idx] && (
              <div className="signature-dropdown" style={{
                border: "1px solid #ddd",
                borderRadius: "4px",
                padding: "8px",
                backgroundColor: "#fff",
                marginBottom: "8px",
                boxShadow: "0 2px 4px rgba(0,0,0,0.05)"
              }}>
                <div className="d-flex flex-column" style={{ marginBottom: "4px", width: "100%" }}>
                  <div className="d-flex flex-column" style={{ gap: "6px", marginBottom: "4px", width: "100%" }}>
                    <div style={{ flexShrink: 0, width: "100%" }}>
                      <div>
                        {/* Signature canvas is disabled when form is completed or signature exists */}
                        {showSignature[idx] && (
                          <div className="signature-canvas-wrapper" style={{ pointerEvents: isLocked ? "none" : "auto", opacity: isLocked ? 0.5 : 1 }}>
                            <SignatureCanvas
                              penColor="black"
                              canvasProps={{
                                width: 180,
                                height: 60,
                                className: "sigCanvas",
                                style: {
                                  border: "1px solid #ccc",
                                  width: "100%",
                                  maxWidth: "180px",
                                  height: "60px",
                                  backgroundColor: "#f9f9f9",
                                  borderRadius: "4px",
                                  opacity: (isShiftLockedByCompletion(idx) || hasPersistedSignature(idx)) ? "0.7" : "1"
                                }
                              }}
                              ref={(el) => {
                                sigRefs.current[idx] = el;
                                // Disable signature canvas if form is completed (and this shift
                                // isn't newly revealed by a shiftCount change) or this specific
                                // signature is already set
                                if (el && (isShiftLockedByCompletion(idx) || hasPersistedSignature(idx))) {
                                  el.off();
                                }
                              }}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{ width: "100%" }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-primary"
                        style={{ width: "100%" }}
                        title="Set your signature from your user profile"
                        onClick={async () => {
                          // Directly fetch user signature from API
                          if (effectiveUserObj && effectiveUserObj.email && sigRefs.current[idx]) {
                            await fetchUserSignature(idx);
                          }

                          // Set initials and always set title
                          if (effectiveUserObj) {
                            // Set initials if empty
                            if (!initials[idx] && effectiveUserObj.firstName && effectiveUserObj.lastName) {
                              const newInitials = [...initials];
                              newInitials[idx] = effectiveUserObj.firstName.charAt(0) + effectiveUserObj.lastName.charAt(0);
                              setInitials(newInitials);
                            }

                            // Always set title from effectiveUserObj?.jobTitle
                            if (effectiveUserObj?.jobTitle) {
                              const newTitles = [...titles];
                              newTitles[idx] = effectiveUserObj?.jobTitle;
                              setTitles(newTitles);
                            }
                          }
                        }}
                        disabled={
                          // Only disable if this specific shift has a valid signature (data URL)
                          hasPersistedSignature(idx) ||
                          // Or if the entire form is completed (unless this shift was only
                          // revealed after the fact by a shiftCount change)
                           isLocked || isShiftLockedByCompletion(idx)
                        }
                      >
                        Set Signature
                      </button>
                    </div>
                  </div>
                </div>
                <div className="d-flex flex-column" style={{ gap: "6px", marginTop: "6px" }}>
                  <input
                    type="text"
                    placeholder="Initials"
                    value={Array.isArray(initials) ? initials[idx] : ""}
                    onChange={(e) => {
                      const val = e?.target?.value || "";
                      setInitials((prev) => {
                        const arr = Array.isArray(prev) ? [...prev] : ["", "", ""];
                        arr[idx] = val;
                        return arr;
                      });
                    }}
                    className="form-control form-control-sm"
                    style={{ flexGrow: 1 }}
                    disabled={
                      // Disable if this specific shift has a valid signature (data URL)
                      hasPersistedSignature(idx) ||
                      // Or if the entire form is completed (unless this shift was only
                      // revealed after the fact by a shiftCount change)
                       isLocked || isShiftLockedByCompletion(idx)
                    }
                  />
                  <input
                    type="text"
                    placeholder="Title"
                    value={Array.isArray(titles) ? titles[idx] : ""}
                    readOnly={true}
                    className="form-control form-control-sm"
                    style={{ flexGrow: 1, backgroundColor: "#f9f9f9" }}
                    disabled={isShiftLockedByCompletion(idx)}
                  />
                </div>
              </div>
            )}
          </div>
        ))}
        </div>
        <div style={{ fontSize: "12px", color: "#666", marginTop: "8px" }}>
          {effectiveUserObj && effectiveUserObj.signature ? "Signature available" : "No signature available"}
          {" - "}
          <span style={{ fontStyle: "italic" }}>"Set Signature" loads your signature from your profile.</span>
        </div>
      </div>
    </div>
  );
};

export default DailyProgressTwo;