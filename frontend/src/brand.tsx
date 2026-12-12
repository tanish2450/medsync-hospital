import { useEffect, useId, useState, type ReactNode } from "react";
import { DoctorPatient } from "./illustrations";

/** Heart of overlapping pastel shapes with a white cross: many carers, one record. */
export function LogoMark() {
  const clip = `ms-heart-${useId().replace(/:/g, "")}`;
  return (
    <svg viewBox="0 0 64 58" aria-hidden="true">
      <defs><clipPath id={clip}><circle cx="18" cy="18.5" r="15.5" /><circle cx="46" cy="18.5" r="15.5" /><path d="M3.6 24.5 29 52.2a4 4 0 0 0 6 0L60.4 24.5z" /></clipPath></defs>
      <g clipPath={`url(#${clip})`}>
        <rect width="64" height="58" fill="#c4e6fb" />
        <circle cx="14" cy="19" r="18" fill="#cfaaf8" />
        <circle cx="50" cy="20" r="18" fill="#fde97f" />
        <ellipse cx="32" cy="17" rx="15" ry="14" fill="#96d5f8" fillOpacity=".82" />
        <circle cx="16" cy="42" r="16" fill="#aeecad" fillOpacity=".85" />
        <circle cx="40" cy="46" r="17" fill="#faadc7" fillOpacity=".88" />
        <ellipse cx="13" cy="14" rx="3.2" ry="4.4" transform="rotate(-35 13 14)" fill="#fff" />
        <ellipse cx="50" cy="14" rx="3.2" ry="4.4" transform="rotate(35 50 14)" fill="#fff" />
      </g>
      <path d="M27 16h6a2 2 0 0 1 2 2v6h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-6v6a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-6h-6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2h6v-6a2 2 0 0 1 2-2z" fill="#fff" />
    </svg>
  );
}
export const Logo = () => <div className="logo"><LogoMark /><span>Med<b>sync</b></span></div>;

const P: Record<string, ReactNode> = {
  home: <><path d="M3 11l9-8 9 8v10H3z" /><path d="M9 21v-6h6v6" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 3-6 6.5-6s6.5 2.4 6.5 6" /><circle cx="17.5" cy="9" r="2.5" /><path d="M17.5 14c2.4 0 4 1.8 4 4.5" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  pill: <><path d="M10.5 20.5a5 5 0 0 1-7-7l9-9a5 5 0 0 1 7 7z" /><path d="M8.5 8.5l7 7" /></>,
  upload: <><path d="M12 16V4M7 9l5-5 5 5M4 20h16" /></>,
  bag: <><path d="M5 7h14l-1 13H6z" /><path d="M9 7a3 3 0 0 1 6 0" /></>,
  heart: <path d="M12 20s-8-5-8-11a4.5 4.5 0 0 1 8-2.5A4.5 4.5 0 0 1 20 9c0 6-8 11-8 11z" />,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></>,
  scan: <><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  check: <><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.7 2.7L16 9.5" /></>,
  truck: <><path d="M2 6h12v10H2zM14 10h4l3 3v3h-7z" /><circle cx="6" cy="18" r="2" /><circle cx="17" cy="18" r="2" /></>,
  bell: <><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7z" /><path d="M10 20a2 2 0 0 0 4 0" /></>,
  moon: <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5" /></>,
  text: <path d="M4 19L9 5l5 14M6 14h6M16 19v-7M16 12c0-2 4-2 4 0v7" />,
  out: <><path d="M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5M15 8l4 4-4 4M19 12H9" /></>,
  pin: <><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></>,
  flask: <><path d="M9 3h6M10 3v6l-5.5 9.5A2 2 0 0 0 6.2 21h11.6a2 2 0 0 0 1.7-2.5L14 9V3" /><path d="M7.5 15h9" /></>,
  more: <><circle cx="5" cy="12" r="1.3" /><circle cx="12" cy="12" r="1.3" /><circle cx="19" cy="12" r="1.3" /></>,
  building: <><path d="M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 9h4a1 1 0 0 1 1 1v11M3 21h18" /><path d="M8 8h3M8 12h3M8 16h3" /></>,
  chat: <><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9.5h8M8 12.5h5" /></>,
  alert: <><path d="M12 3l9.5 17h-19z" /><path d="M12 10v4.5M12 17.5v.5" /></>,
  phone: <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z" />,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>,
  gauge: <><path d="M4 18a8 8 0 1 1 16 0" /><path d="M12 18l4-6" /><path d="M7.5 13.5l.01 0M12 10l.01 0M16.5 13.5l.01 0" /></>,
  play: <path d="M7 4.5v15l12-7.5z" />,
};
export type IconName = keyof typeof P;
export const Icon = ({ n }: { n: IconName }) => <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">{P[n]}</svg>;

export const NAV_ICON: Record<string, IconName> = {
  "/": "home", "/find": "search", "/health": "heart", "/appointments": "calendar", "/caregivers": "users", "/prescriptions": "upload", "/orders": "bag",
  "/patients": "users", "/scans": "scan", "/availability": "clock", "/doctors": "user", "/confirmations": "check", "/departments": "building", "/staff": "users", "/facilities": "flask", "/messages": "chat", "/labs": "flask", "/reception": "phone", "/call": "phone", "/test-bench": "gauge",
};
export const navIcon = (path: string, role: string): IconName => (role === "caregiver" && path === "/" ? "heart" : role === "pharmacy" && path === "/" ? "truck" : role === "lab" && path === "/" ? "flask" : NAV_ICON[path] ?? "home");

/** Light / dark theme, remembered per browser. Light is the default. */
export function useTheme() {
  const [t, setT] = useState<"dark" | "light">(() => { try { return localStorage.getItem("theme") === "dark" ? "dark" : "light"; } catch { return "light"; } });
  useEffect(() => { document.documentElement.dataset.theme = t; try { localStorage.setItem("theme", t); } catch { /* storage unavailable */ } }, [t]);
  return [t, () => setT(t === "dark" ? "light" : "dark")] as const;
}
/** Sets the role on <html> so the whole page (background, scrollbars, modals) takes that role's accent. */
export function useRoleSkin(role: string | null | undefined) {
  useEffect(() => { if (role) document.documentElement.dataset.role = role; else delete document.documentElement.dataset.role; return () => { delete document.documentElement.dataset.role; }; }, [role]);
}

/** Split-screen frame for sign in, sign up and finishing a profile. */
export function AuthShell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="auth">
      <section className="art" aria-hidden={false}>
        <svg className="shapes" viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <defs>
            <radialGradient id="ga"><stop offset="0" stopColor="var(--accent)" stopOpacity=".16" /><stop offset="1" stopColor="var(--accent)" stopOpacity="0" /></radialGradient>
            <radialGradient id="gb"><stop offset="0" stopColor="var(--accent)" stopOpacity=".1" /><stop offset="1" stopColor="var(--accent)" stopOpacity="0" /></radialGradient>
            <pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.3" fill="var(--line-2)" /></pattern>
          </defs>
          <rect width="600" height="800" fill="url(#dots)" opacity=".7" />
          <circle className="blob" cx="470" cy="170" r="230" fill="url(#ga)" />
          <circle className="blob b2" cx="90" cy="640" r="260" fill="url(#gb)" />
          <circle className="blob b3" cx="520" cy="700" r="140" fill="url(#ga)" />
        </svg>
        <Logo />
        <div className="preview" aria-hidden="true">
          <DoctorPatient />
          <div className="pc"><i><Icon n="check" /></i><div><b>Metformin 500 mg taken</b><small>8:02 am · on time</small></div></div>
        </div>
        <div>
          <h2>One plan.<br /><em>Every</em> doctor.<br /><span>Zero</span> missed doses.</h2>
          <p>MedSync keeps every prescription, reminder and refill in one place, and warns you before two medicines clash.</p>
          <div className="pts"><span>Interaction checks</span><span>Smart reminders</span><span>Pharmacy delivery</span></div>
        </div>
      </section>
      <section className="panel" style={wide ? { alignItems: "start" } : undefined}>{children}</section>
    </div>
  );
}
