import { scan } from "./db.js";

/**
 * MedSync runs as one hospital: its departments, its doctors and nurses, one in-house lab and one hospital pharmacy.
 * The lab and pharmacy are the single records marked `inHouse` (older data: the first active one).
 */

export interface Department { id: string; name: string; description?: string; active: boolean; createdAt: string }

/** Departments created on first setup; the admin can add more. Doctors' `specialty` holds their department name. */
export const DEFAULT_DEPARTMENTS: { name: string; description: string }[] = [
  { name: "General Medicine", description: "Fever, infections, diabetes, BP and general check-ups" },
  { name: "Cardiology", description: "Heart and blood pressure" },
  { name: "Dermatology", description: "Skin, hair and nails" },
  { name: "Orthopaedics", description: "Bones, joints and back" },
  { name: "Paediatrics", description: "Children's health" },
  { name: "Gynaecology", description: "Women's health and pregnancy" },
  { name: "ENT", description: "Ear, nose and throat" },
  { name: "Ophthalmology", description: "Eyes and vision" },
  { name: "Endocrinology", description: "Diabetes, thyroid and hormones" },
  { name: "Emergency", description: "Round-the-clock emergency care" },
];

export const slug = (name: string) => name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

interface Place { id: string; name: string; active?: boolean; inHouse?: boolean; createdAt?: string; staffIds?: string[] }
const pick = <T extends Place>(rows: T[]) =>
  rows.find((r) => r.inHouse && r.active !== false) ?? rows.filter((r) => r.active !== false).sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""))[0] ?? null;

export async function inHouseLab<T extends Place = Place & Record<string, any>>(): Promise<T | null> { return pick(await scan<T>("Labs")); }
export async function inHousePharmacy<T extends Place = Place & Record<string, any>>(): Promise<T | null> { return pick(await scan<T>("Pharmacies")); }
