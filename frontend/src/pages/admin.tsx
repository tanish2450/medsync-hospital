import { useState } from "react";
import { Link } from "react-router-dom";
import { get, post, put } from "../api";
import { Badge, Empty, ErrorBox, Modal, Skeleton, fmtDateTime, useLoad } from "../components";
import { DoctorPatient, DoctorReviews, NurseDesk, NursePhone, PageBanner, Pharmacist } from "../illustrations";

export function AdminHome() {
  const pts = useLoad(() => get<any[]>("/patients")); const docs = useLoad(() => get<any[]>("/doctors")); const appts = useLoad(() => get<any[]>("/appointments"));
  const conf = useLoad(() => get<any[]>("/confirmations"), [], 30000); const low = useLoad(() => get<any[]>("/adherence/low"), [], 60000);
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const todays = (appts.data ?? []).filter((a) => a.slotStart.startsWith(today) && a.status === "Booked");
  return (
    <div><PageBanner title="Overview" sub="Patients, doctors and today's appointments in your departments." art={<NurseDesk />} />
      <div className="kpis">
        <div className="kpi k-coral"><span className="lbl">Patients</span><span className="n">{pts.data?.length ?? "…"}</span></div>
        <div className="kpi k-mint sq"><span className="lbl">Doctors</span><span className="n">{docs.data?.length ?? "…"}</span></div>
        <div className="kpi k-sun tri"><span className="lbl">Appointments today</span><span className="n">{appts.data ? todays.length : "…"}</span></div>
        <div className="kpi k-lilac"><span className="lbl">Pending confirmations</span><span className="n">{conf.data ? conf.data.filter((t) => t.status === "Pending" || t.status === "Sent").length : "…"}</span></div>
      </div>
      <div className="card gap"><h2>Patients with low adherence (read-only)</h2>
        {low.data?.length ? <table><tbody>{low.data.map((r) => <tr key={r.patientId}><td><Link to={`/patient/${r.patientId}`}>{r.name}</Link></td><td><Badge v="Missed" /> {r.percent}% over 7 days</td><td className="muted">{r.missed} missed doses</td></tr>)}</tbody></table> : <Empty>No patients below 70% this week.</Empty>}</div>
      <div className="card"><h2>Today</h2>{todays.length ? <table><tbody>{todays.map((a) => <tr key={a.id}><td>{fmtDateTime(a.slotStart)}</td><td><Link to={`/patient/${a.patientId}`}>{a.patientName}</Link></td><td>{a.doctorName}</td></tr>)}</tbody></table> : <span className="muted">No appointments today</span>}</div>
    </div>
  );
}

export function AdminPatients() {
  const [q, setQ] = useState(""); const { data, error, reload } = useLoad(() => get<any[]>(`/patients?q=${encodeURIComponent(q)}`), [q]);
  const [open, setOpen] = useState(false);
  return (
    <div><PageBanner title="Patients" sub="Register patients and keep their details up to date." art={<DoctorPatient />} action={<button className="primary" onClick={() => setOpen(true)}>Register patient</button>} />
      <input placeholder="Search by name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} /><ErrorBox e={error} />
      <div className="card gap"><table><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Doctors</th></tr></thead><tbody>
        {data?.map((p) => <tr key={p.id}><td><Link to={`/patient/${p.id}`}>{p.name}</Link></td><td>{p.phone ?? "—"}</td><td>{p.email}</td><td>{p.assignedDoctors?.length ?? 0}</td></tr>)}</tbody></table></div>
      {open && <RegisterPatient onClose={() => setOpen(false)} onDone={reload} />}
    </div>
  );
}

function RegisterPatient({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState<any>({ name: "", email: "", phone: "", dob: "", gender: "", address: "" }); const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="Register patient" onClose={onClose}>
      <p className="muted">A Cognito account is created and a temporary password is emailed to the patient.</p>
      {(["name", "email", "phone", "dob", "gender", "address"] as const).map((k) => <div key={k}><label>{k}</label><input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>)}
      <ErrorBox e={err} /><button className="primary gap" onClick={async () => { try { await post("/patients", f); onDone(); onClose(); } catch (e) { setErr(e); } }}>Register</button>
    </Modal>
  );
}

const LANGS = ["English", "Hindi", "Kannada", "Tamil", "Telugu", "Malayalam", "Marathi", "Bengali"];
interface Dept { id: string; name: string; description?: string; active: boolean; doctors: number }
const useDepts = () => useLoad(() => get<Dept[]>("/departments"));

/** Multi-select chips for a fixed list. */
function Chips({ options, value, onChange }: { options: string[]; value: string[]; onChange: (v: string[]) => void }) {
  return <div className="chips">{options.map((o) => { const on = value.includes(o); return <button type="button" key={o} className={`chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== o) : [...value, o])}>{o}</button>; })}</div>;
}

// ---------- departments ----------
export function AdminDepartments() {
  const { data, error, loading, reload } = useDepts(); const [f, setF] = useState({ name: "", description: "" }); const [err, setErr] = useState<unknown>(null);
  const add = async () => { setErr(null); try { await post("/departments", f); setF({ name: "", description: "" }); reload(); } catch (e) { setErr(e); } };
  const toggle = async (d: Dept) => { setErr(null); try { await put(`/departments/${d.id}`, { active: !d.active }); reload(); } catch (e) { setErr(e); } };
  return (
    <div><PageBanner title="Departments" sub="The hospital's departments. Doctors belong to one; nurses work in one or more, or hospital-wide." art={<NurseDesk />} /><ErrorBox e={error ?? err} />
      <div className="card"><table><thead><tr><th>Department</th><th>Doctors</th><th>Status</th><th /></tr></thead><tbody>
        {data?.map((d) => <tr key={d.id}><td><b>{d.name}</b>{d.description && <div className="muted">{d.description}</div>}</td><td>{d.doctors}</td><td><Badge v={d.active ? "Active" : "Expired"} /></td>
          <td><button className="sm" onClick={() => toggle(d)}>{d.active ? "Deactivate" : "Activate"}</button></td></tr>)}</tbody></table>
        {loading && !data && <Skeleton lines={4} />}</div>
      <div className="card"><h2>Add a department</h2><div className="grid2">
        <div className="fld"><label>Name</label><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Neurology" /></div>
        <div className="fld"><label>What it covers (shown to patients)</label><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div></div>
        <button className="primary gap" disabled={f.name.trim().length < 2} onClick={add}>Add department</button></div>
    </div>
  );
}

// ---------- doctors ----------
export function AdminDoctors() {
  const { data, error, loading, reload } = useLoad(() => get<any[]>("/doctors")); const [edit, setEdit] = useState<any | null>(null); const [err, setErr] = useState<unknown>(null);
  const toggle = async (d: any) => { setErr(null); try { await put(`/doctors/${d.id}`, { active: !d.active }); reload(); } catch (e) { setErr(e); } };
  return (
    <div><PageBanner title="Doctors" sub="The hospital's doctors: department, room and consultation fee. Doctors set their own working hours under Availability." art={<DoctorReviews />} action={<button className="primary" onClick={() => setEdit({})}>Add doctor</button>} /><ErrorBox e={error ?? err} />
      <div className="card"><table><thead><tr><th>Name</th><th>Department</th><th>Room</th><th>Fee</th><th>Languages</th><th>Status</th><th /></tr></thead><tbody>
        {data?.map((d) => <tr key={d.id}><td>{d.name}<div className="muted">{d.registrationNo}</div></td><td>{d.specialty}</td><td>{d.room ?? "—"}</td><td>₹{d.fee}</td><td className="muted">{d.languages?.join(", ")}</td><td><Badge v={d.active ? "Active" : "Expired"} /></td>
          <td className="actions"><button className="sm" onClick={() => setEdit(d)}>Edit</button> <button className="sm" onClick={() => toggle(d)}>{d.active ? "Deactivate" : "Activate"}</button></td></tr>)}</tbody></table>
        {loading && !data && <Skeleton lines={4} />}
        {data && !data.length && <Empty>No doctors yet. Add the first one with "Add doctor".</Empty>}</div>
      {edit && <DoctorForm doctor={edit} onClose={() => setEdit(null)} onDone={reload} />}
    </div>
  );
}

function DoctorForm({ doctor, onClose, onDone }: { doctor: any; onClose: () => void; onDone: () => void }) {
  const isNew = !doctor.id; const depts = useDepts();
  const [f, setF] = useState<any>({ name: doctor.name ?? "", email: "", specialty: doctor.specialty ?? "", room: doctor.room ?? "", fee: doctor.fee ?? 500, registrationNo: doctor.registrationNo ?? "",
    qualifications: doctor.qualifications ?? "", consultationHours: doctor.consultationHours ?? "", languages: doctor.languages ?? ["English"] });
  const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const set = (k: string, v: unknown) => setF((s: any) => ({ ...s, [k]: v }));
  const save = async () => {
    setBusy(true); setErr(null);
    const body = { name: f.name, specialty: f.specialty, room: f.room || undefined, fee: Number(f.fee), registrationNo: f.registrationNo, qualifications: f.qualifications || undefined, consultationHours: f.consultationHours || undefined, languages: f.languages };
    try {
      if (isNew) await post("/doctors", { ...body, email: f.email, availability: { slotMinutes: 30, weeklyHours: {}, breaks: [], leaveDates: [] } });
      else await put(`/doctors/${doctor.id}`, body);
      onDone(); onClose();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const inp = (k: string, label: string, type = "text") => <div className="fld"><label>{label}</label><input type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} /></div>;
  return (
    <Modal title={isNew ? "Add a doctor" : `Edit ${doctor.name}`} onClose={onClose}>
      {isNew && <p className="muted">A login is created and the doctor gets an email with a temporary password.</p>}
      <div className="grid2">{inp("name", "Full name")}{isNew && inp("email", "Email", "email")}
        <div className="fld"><label>Department</label><select value={f.specialty} onChange={(e) => set("specialty", e.target.value)}><option value="">Choose…</option>{depts.data?.filter((d) => d.active).map((d) => <option key={d.id}>{d.name}</option>)}</select></div>
        {inp("room", "Room / OPD (e.g. OPD 4)")}{inp("fee", "Consultation fee (₹)", "number")}{inp("registrationNo", "Medical registration no.")}{inp("qualifications", "Qualifications")}{inp("consultationHours", "Consultation hours (shown to patients)")}</div>
      <label>Languages spoken</label><Chips options={LANGS} value={f.languages} onChange={(v) => set("languages", v)} />
      <ErrorBox e={err} /><button className="primary gap" disabled={busy || !f.name || !f.specialty || (isNew && !f.email)} onClick={save}>{busy ? "Saving…" : isNew ? "Add doctor" : "Save"}</button>
    </Modal>
  );
}

// ---------- staff ----------
const ROLE_NAME: Record<string, string> = { admin: "Admin", admin_nurse: "Nurse", doctor: "Doctor", lab: "Lab staff", pharmacy: "Pharmacy staff" };
export function AdminStaff() {
  const { data, error, loading, reload } = useLoad(() => get<any[]>("/staff")); const [adding, setAdding] = useState(false); const [scope, setScope] = useState<any | null>(null);
  return (
    <div><PageBanner title="Staff" sub="Everyone who works at the hospital. Nurses see the patients of their departments; hospital-wide nurses (e.g. Emergency) and admins see everyone." art={<NursePhone />} action={<button className="primary" onClick={() => setAdding(true)}>Add staff</button>} /><ErrorBox e={error} />
      <div className="card"><table><thead><tr><th>Name</th><th>Role</th><th>Email</th><th>Departments</th><th /></tr></thead><tbody>
        {data?.map((u) => <tr key={u.id}><td>{u.name}</td><td>{ROLE_NAME[u.role] ?? u.role}</td><td className="muted">{u.email}</td>
          <td>{u.allDepartments ? <Badge v="Active" /> : null}{u.allDepartments ? " All departments" : u.departments?.join(", ") || "—"}</td>
          <td>{u.role === "admin_nurse" && <button className="sm" onClick={() => setScope(u)}>Departments</button>}</td></tr>)}</tbody></table>
        {loading && !data && <Skeleton lines={5} />}
        <p className="muted">Doctors are added from the Doctors page.</p></div>
      {adding && <StaffForm onClose={() => setAdding(false)} onDone={reload} />}
      {scope && <StaffForm nurse={scope} onClose={() => setScope(null)} onDone={reload} />}
    </div>
  );
}

function StaffForm({ nurse, onClose, onDone }: { nurse?: any; onClose: () => void; onDone: () => void }) {
  const depts = useDepts();
  const [f, setF] = useState<any>({ role: "admin_nurse", name: "", email: "", allDepartments: nurse?.allDepartments ?? false, departments: nurse?.departments ?? [] });
  const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const set = (k: string, v: unknown) => setF((s: any) => ({ ...s, [k]: v }));
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      if (nurse) await put(`/staff/${nurse.id}`, { departments: f.departments, allDepartments: f.allDepartments });
      else await post("/staff", f);
      onDone(); onClose();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const isNurse = nurse || f.role === "admin_nurse";
  return (
    <Modal title={nurse ? `${nurse.name}: departments` : "Add staff"} onClose={onClose}>
      {!nurse && <>
        <p className="muted">They get an email with a temporary password.</p>
        <div className="grid2">
          <div className="fld"><label>Role</label><select value={f.role} onChange={(e) => set("role", e.target.value)}><option value="admin_nurse">Nurse</option><option value="admin">Admin</option><option value="lab">Lab staff</option><option value="pharmacy">Pharmacy staff</option></select></div>
          <div className="fld"><label>Full name</label><input value={f.name} onChange={(e) => set("name", e.target.value)} /></div>
          <div className="fld full"><label>Email</label><input type="email" value={f.email} onChange={(e) => set("email", e.target.value)} /></div></div></>}
      {isNurse && <>
        <label className="check gap"><input type="checkbox" checked={f.allDepartments} onChange={(e) => set("allDepartments", e.target.checked)} /> Hospital-wide access (e.g. Emergency nurses)</label>
        {!f.allDepartments && <><label>Departments</label><Chips options={(depts.data ?? []).filter((d) => d.active).map((d) => d.name)} value={f.departments} onChange={(v) => set("departments", v)} /></>}
      </>}
      <ErrorBox e={err} />
      <button className="primary gap" disabled={busy || (!nurse && (!f.name || !f.email)) || (isNurse && !f.allDepartments && !f.departments.length)} onClick={save}>{busy ? "Saving…" : nurse ? "Save" : "Add"}</button>
    </Modal>
  );
}

// ---------- the hospital lab and pharmacy ----------
export function AdminFacilities() {
  const lab = useLoad(() => get<{ lab: any }>("/lab")); const ph = useLoad(() => get<{ pharmacy: any }>("/pharmacy")); const tests = useLoad(() => get<any[]>("/lab-tests"));
  const [l, setL] = useState<any>(null); const [p, setP] = useState<any>(null); const [msg, setMsg] = useState(""); const [err, setErr] = useState<unknown>(null);
  const L = l ?? { name: lab.data?.lab?.name ?? "MedSync Lab", phone: lab.data?.lab?.phone ?? "", hours: lab.data?.lab?.hours ?? "", homeCollection: lab.data?.lab?.homeCollection ?? true, tests: lab.data?.lab?.tests ?? [] };
  const P = p ?? { name: ph.data?.pharmacy?.name ?? "MedSync Pharmacy", phone: ph.data?.pharmacy?.phone ?? "", hours: ph.data?.pharmacy?.hours ?? "", delivery: ph.data?.pharmacy?.delivery ?? true };
  const save = async (path: string, body: unknown, what: string) => { setErr(null); setMsg(""); try { await put(path, body); setMsg(`${what} saved.`); lab.reload(); ph.reload(); } catch (e) { setErr(e); } };
  const txt = (o: any, set: (v: any) => void, k: string, label: string) => <div className="fld"><label>{label}</label><input value={o[k]} onChange={(e) => set({ ...o, [k]: e.target.value })} /></div>;
  const names = (tests.data ?? []).map((t) => t.name); const codeOf = (n: string) => tests.data?.find((t) => t.name === n)?.code;
  return (
    <div><PageBanner title="Lab & pharmacy" sub="The hospital's own lab and pharmacy. Lab orders and medicine orders go here. Add their staff from the Staff page." art={<Pharmacist />} />
      <ErrorBox e={err ?? lab.error ?? ph.error} />{msg && <div className="success">{msg}</div>}
      <div className="card"><h2>Hospital lab</h2><div className="grid2">{txt(L, setL, "name", "Name")}{txt(L, setL, "phone", "Phone")}{txt(L, setL, "hours", "Opening hours")}</div>
        <label className="check"><input type="checkbox" checked={L.homeCollection} onChange={(e) => setL({ ...L, homeCollection: e.target.checked })} /> Offers home sample collection</label>
        <label>Tests offered</label><Chips options={names} value={(tests.data ?? []).filter((t) => L.tests.includes(t.code)).map((t) => t.name)} onChange={(v) => setL({ ...L, tests: v.map(codeOf).filter(Boolean) })} />
        <div className="muted gap">{lab.loading && !lab.data ? "Loading…" : lab.data?.lab ? `${lab.data.lab.staffIds?.length ?? 0} staff login(s)` : "Not set up yet: save to create it."}</div>
        <button className="primary gap" disabled={!lab.data || !L.tests.length} onClick={() => save("/lab", L, "Lab")}>Save lab</button></div>
      <div className="card"><h2>Hospital pharmacy</h2><div className="grid2">{txt(P, setP, "name", "Name")}{txt(P, setP, "phone", "Phone")}{txt(P, setP, "hours", "Opening hours")}</div>
        <label className="check"><input type="checkbox" checked={P.delivery} onChange={(e) => setP({ ...P, delivery: e.target.checked })} /> Delivers medicines to patients' homes (otherwise pickup only)</label>
        <div className="muted gap">{ph.loading && !ph.data ? "Loading…" : ph.data?.pharmacy ? `${ph.data.pharmacy.staffIds?.length ?? 0} staff login(s)` : "Not set up yet: save to create it."}</div>
        <button className="primary gap" disabled={!ph.data} onClick={() => save("/pharmacy", P, "Pharmacy")}>Save pharmacy</button></div>
    </div>
  );
}

export function AdminConfirmations() {
  const { data, error, loading } = useLoad(() => get<any[]>("/confirmations"), [], 15000);
  return (
    <div><PageBanner title="Day-before confirmations" sub="At 18:00 IST every day each doctor is asked to confirm tomorrow's appointments. Unanswered tasks are flagged here for a phone call or reassignment." art={<NursePhone />} /><ErrorBox e={error} />
      <div className="card"><table><thead><tr><th>Appointment</th><th>Doctor</th><th>Patient</th><th>Status</th><th>Sent</th><th>Delivery</th><th /></tr></thead><tbody>
        {data?.map((t) => <tr key={t.appointmentId}><td>{fmtDateTime(t.slotStart)}</td><td>{t.doctorName}</td><td>{t.patientName}</td><td><Badge v={t.status} /></td><td>{t.sentAt ? fmtDateTime(t.sentAt) : "—"}</td>
          <td className="muted">{Object.entries(t.deliveryStatus ?? {}).map(([c, s]) => `${c}: ${s}`).join(", ") || "—"}</td><td>{t.needsCall && <Badge v="Cancelled" />}{t.needsCall && " Needs a call"}</td></tr>)}
        {!loading && !data?.length && <tr><td colSpan={7} className="muted">No confirmation tasks yet. They are created automatically the evening before an appointment.</td></tr>}</tbody></table></div>
    </div>
  );
}
