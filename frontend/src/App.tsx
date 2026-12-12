import { useEffect, useState } from "react";
import { NavLink, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useAuth, type Role } from "./auth";
import { FinishProfile } from "./pages/SignUp";
import Profile from "./pages/Profile";
import { OrdersPage } from "./pages/Orders";
import { PharmacyOrders } from "./pages/PharmacyOrders";
import { PrescriptionUpload } from "./pages/ScanUpload";
import { DoctorScans, ScanReview } from "./pages/ScanReview";
import { NotificationBell } from "./components";
import { Icon, Logo, navIcon, useRoleSkin, useTheme } from "./brand";
import Login from "./pages/Login";
import { AdminHome, AdminPatients, AdminDoctors, AdminConfirmations, AdminDepartments, AdminStaff, AdminFacilities } from "./pages/admin";
import { DoctorPatients, DoctorAvailability } from "./pages/doctor";
import { PatientHome, FindDoctors, DoctorProfile, Health, Caregivers, CaregiverHome } from "./pages/patient";
import { PatientDetail } from "./pages/PatientDetail";
import { AppointmentsPage } from "./pages/Appointments";
import { MessagesPage } from "./pages/Chat";
import { AdminLabs, DoctorLabs, LabBoard, PatientLabs } from "./pages/Labs";
import { ReceptionDesk } from "./pages/Reception";
import { TestBench } from "./pages/TestBench";
import { CallHospital } from "./pages/CallHospital";

const NAV: Record<Role, [string, string][]> = {
  admin: [["/", "Overview"], ["/departments", "Departments"], ["/doctors", "Doctors"], ["/staff", "Staff"], ["/facilities", "Lab & pharmacy"], ["/patients", "Patients"], ["/appointments", "Appointments"], ["/reception", "Reception calls"], ["/confirmations", "Confirmations"], ["/labs", "Lab orders"], ["/test-bench", "Test bench"]],
  admin_nurse: [["/", "Overview"], ["/reception", "Reception calls"], ["/patients", "Patients"], ["/appointments", "Appointments"], ["/messages", "Messages"], ["/confirmations", "Confirmations"], ["/labs", "Lab orders"]],
  doctor: [["/patients", "My patients"], ["/messages", "Messages"], ["/labs", "Lab orders"], ["/scans", "Prescription uploads"], ["/appointments", "Appointments"], ["/availability", "Availability"]],
  patient: [["/", "Home"], ["/call", "Call hospital"], ["/find", "Our doctors"], ["/appointments", "Appointments"], ["/labs", "Lab reports"], ["/messages", "Messages"], ["/health", "My health"], ["/orders", "Order medicines"], ["/prescriptions", "Upload prescription"], ["/caregivers", "Caregivers"]],
  caregiver: [["/", "Linked patients"], ["/orders", "Order medicines"]],
  pharmacy: [["/", "Orders"]],
  lab: [["/", "Lab orders"]],
};
const TOP: Role[] = ["patient", "caregiver"];
/** How many top-bar tabs fit before the rest move into "More" (desktop), and how many fit in the phone tab bar. */
const TOP_TABS = 6;
const PHONE_TABS = 4;
/** Phone tab labels: the bar has room for one short word each. */
const SHORT: Record<string, string> = { "Call hospital": "Call", "Our doctors": "Doctors", "Appointments": "Visits", "Lab reports": "Labs", "My health": "Health", "Order medicines": "Medicines", "Upload prescription": "Prescription", "Linked patients": "Patients" };
const ROLE_LABEL: Record<Role, string> = { admin: "Hospital admin", admin_nurse: "Nurse", doctor: "Doctor", patient: "Patient", caregiver: "Caregiver", pharmacy: "Pharmacy", lab: "Lab" };

function useLargeText() {
  const [on, setOn] = useState(() => { try { return localStorage.getItem("largeText") === "1"; } catch { return false; } });
  useEffect(() => { document.body.classList.toggle("large-text", on); try { localStorage.setItem("largeText", on ? "1" : "0"); } catch { /* storage unavailable */ } }, [on]);
  return [on, setOn] as const;
}

export default function App() {
  const { me, ready, logout } = useAuth();
  const [large, setLarge] = useLargeText();
  const [theme, toggleTheme] = useTheme();
  const { pathname } = useLocation();
  const [more, setMore] = useState(false);
  useEffect(() => setMore(false), [pathname]);
  useEffect(() => {
    if (!more) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMore(false); };
    window.addEventListener("keydown", esc); return () => window.removeEventListener("keydown", esc);
  }, [more]);
  useRoleSkin(me?.role);
  if (!ready) return <div className="page"><div className="skeleton" /></div>;
  if (!me) return <Login />;
  if (!me.role) return <FinishProfile />;
  const role: Role = me.role;
  const home = role === "doctor" ? "/patients" : "/";
  const links = NAV[role];
  const desk = role === "admin" || role === "admin_nurse";

  // keyed wrapper replays the enter animation on every navigation
  const routes = (
    <div className="route" key={pathname}><Routes>
      {desk && <>
        <Route path="/" element={<AdminHome />} /><Route path="/patients" element={<AdminPatients />} />
        <Route path="/confirmations" element={<AdminConfirmations />} /><Route path="/reception" element={<ReceptionDesk />} />
        <Route path="/labs" element={<AdminLabs />} />
      </>}
      {role === "admin" && <>
        <Route path="/departments" element={<AdminDepartments />} /><Route path="/doctors" element={<AdminDoctors />} /><Route path="/staff" element={<AdminStaff />} />
        <Route path="/facilities" element={<AdminFacilities />} /><Route path="/test-bench" element={<TestBench />} />
      </>}
      {role === "doctor" && <><Route path="/patients" element={<DoctorPatients />} /><Route path="/availability" element={<DoctorAvailability />} /></>}
      {role === "patient" && <><Route path="/" element={<PatientHome />} /><Route path="/find" element={<FindDoctors />} /><Route path="/doctor/:id" element={<DoctorProfile />} /><Route path="/health" element={<Health />} /><Route path="/caregivers" element={<Caregivers />} /><Route path="/call" element={<CallHospital />} /></>}
      {role === "caregiver" && <Route path="/" element={<CaregiverHome />} />}
      {role === "pharmacy" && <Route path="/" element={<PharmacyOrders />} />}
      {role === "lab" && <Route path="/" element={<LabBoard />} />}
      {role === "patient" && <Route path="/labs" element={<PatientLabs />} />}
      {role === "doctor" && <Route path="/labs" element={<DoctorLabs />} />}
      {(desk || ["doctor", "patient"].includes(role)) && <Route path="/appointments" element={<AppointmentsPage />} />}
      {["admin_nurse", "doctor", "patient"].includes(role) && <Route path="/messages" element={<MessagesPage />} />}
      {role !== "pharmacy" && role !== "lab" && <Route path="/patient/:id" element={<PatientDetail />} />}
      <Route path="/profile" element={<Profile />} />
      {(role === "patient" || role === "caregiver") && <Route path="/orders" element={<OrdersPage />} />}
      {role === "patient" && <Route path="/prescriptions" element={<PrescriptionUpload />} />}
      {role === "doctor" && <><Route path="/scans" element={<DoctorScans />} /><Route path="/scans/:id" element={<ScanReview />} /></>}
      <Route path="*" element={<Navigate to={home} replace />} />
    </Routes></div>
  );
  const initials = (me.name || me.email || "?").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const first = (me.name || "").split(" ")[0];
  const tools = (
    <div className="tools">
      <button className="iconbtn hide-sm" onClick={() => setLarge(!large)} aria-pressed={large} title="Larger text" aria-label="Larger text"><Icon n="text" /></button>
      <button className="iconbtn" onClick={toggleTheme} title={theme === "dark" ? "Light theme" : "Dark theme"} aria-label="Toggle theme"><Icon n={theme === "dark" ? "sun" : "moon"} /></button>
      <NotificationBell />
    </div>
  );
  const link = (to: string, label: string, cls: (a: boolean) => string) => (
    <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => cls(isActive)}><Icon n={navIcon(to, role)} />{label}</NavLink>
  );

  if (TOP.includes(role)) {
    const extra = links.slice(TOP_TABS); const phoneExtra = links.slice(PHONE_TABS);
    const inMore = (list: [string, string][]) => list.some(([to]) => (to === "/" ? pathname === "/" : pathname.startsWith(to)));
    const moreLinks = (list: [string, string][]) => list.map(([to, label]) => link(to, label, (a) => (a ? "active" : "")));
    return (
      <>
        <div className="topband" aria-hidden="true" />
        <header className="topbar"><div className="in">
          <Logo />
          <nav className="tabs" aria-label="Main">
            {links.slice(0, TOP_TABS).map(([to, label]) => link(to, label, (a) => (a ? "active" : "")))}
          </nav>
          {extra.length > 0 && <div className="more">
            <button type="button" className={`moretab${inMore(extra) ? " active" : ""}`} aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(!more)}><Icon n="more" />More</button>
            {more && <div className="morepanel" role="menu">{moreLinks(extra)}</div>}
          </div>}
          {tools}
          <NavLink to="/profile" className="avatarbtn" title="Your profile"><span className="avatar">{initials}</span><span className="hide-sm">{first}</span></NavLink>
          <button className="iconbtn hide-sm" onClick={logout} title="Sign out" aria-label="Sign out"><Icon n="out" /></button>
        </div></header>
        {more && <div className="morescrim" onClick={() => setMore(false)} aria-hidden="true" />}
        <main className="page">{routes}</main>
        <nav className="tabbar" aria-label="Mobile">
          {links.slice(0, PHONE_TABS).map(([to, label]) => link(to, SHORT[label] ?? label, (a) => (a ? "active" : "")))}
          {phoneExtra.length > 0
            ? <button type="button" className={`moretab${inMore(phoneExtra) || pathname === "/profile" ? " active" : ""}`} aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(!more)}><Icon n="more" />More</button>
            : <NavLink to="/profile" className={({ isActive }) => (isActive ? "active" : "")}><Icon n="user" />Profile</NavLink>}
          {more && phoneExtra.length > 0 && <div className="moresheet" role="menu">
            {moreLinks(phoneExtra)}
            <NavLink to="/profile" className={({ isActive }) => (isActive ? "active" : "")}><Icon n="user" />Profile</NavLink>
            <button type="button" onClick={logout}><Icon n="out" />Sign out</button>
          </div>}
        </nav>
      </>
    );
  }
  return (
    <div className="shell">
      <div className="topband" aria-hidden="true" />
      <nav className="side" aria-label="Main">
        <Logo />
        {links.map(([to, label]) => link(to, label, (a) => `nav${a ? " active" : ""}`))}
        <div className="who">
          <NavLink to="/profile" className="id" style={{ textDecoration: "none" }}><span className="avatar sm">{initials}</span><div><b>{me.name}</b>{ROLE_LABEL[role]}</div></NavLink>
          {tools}
          <button className="sm" onClick={logout}>Sign out</button>
        </div>
      </nav>
      <main className="main">{routes}</main>
    </div>
  );
}
