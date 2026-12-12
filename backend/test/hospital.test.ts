import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL, doctorInScope, patientInScope, type Scope } from "../src/lib/scope.js";
import { can, canViewPatient } from "../src/domain/permissions.js";
import { isDesk } from "../src/lib/types.js";
import { SIGNUP_ROLES } from "../src/domain/signup.js";

const depts = new Map([["d-rao", "Cardiology"], ["d-khan", "Dermatology"]]);
const cardio: Scope = { all: false, departments: new Set(["Cardiology"]) };

test("a department nurse sees only patients and doctors of their departments", () => {
  assert.ok(doctorInScope(cardio, "d-rao", depts));
  assert.ok(!doctorInScope(cardio, "d-khan", depts));
  assert.ok(patientInScope(cardio, { assignedDoctors: ["d-khan", "d-rao"] }, depts), "any of the patient's doctors counts");
  assert.ok(!patientInScope(cardio, { assignedDoctors: ["d-khan"] }, depts));
  assert.ok(patientInScope(cardio, { assignedDoctors: [] }, depts), "new patients with no doctor are visible to the front desk");
});

test("hospital-wide nurses and the admin see everything", () => {
  assert.ok(doctorInScope(ALL, "d-khan", depts));
  assert.ok(patientInScope(ALL, { assignedDoctors: ["d-khan"] }, depts));
  assert.ok(canViewPatient({ role: "admin", sub: "a", patient: { id: "p", assignedDoctors: [] } }));
});

test("the admin holds every nurse capability plus hospital management; nurses don't manage the hospital", () => {
  assert.ok(can("admin", "patient.manage"));
  assert.ok(can("admin", "doctor.manage") && can("admin", "pharmacy.manage"));
  assert.ok(!can("admin_nurse", "doctor.manage") && !can("admin_nurse", "pharmacy.manage"));
  assert.ok(isDesk("admin") && isDesk("admin_nurse") && !isDesk("doctor"));
});

test("only patients and caregivers can sign up on their own", () => {
  assert.deepEqual([...SIGNUP_ROLES], ["patient", "caregiver"]);
});
