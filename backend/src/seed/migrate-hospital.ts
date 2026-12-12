/**
 * One-time move of an existing MedSync deployment to the single-hospital model. Safe to re-run.
 *
 *   npm run migrate:hospital -- --dry-run      (prints what would change)
 *   npm run migrate:hospital                   (applies it)
 *
 * Needs AWS credentials for the deployed stack. Table names are read from the stack's TableNames output.
 *
 * - Departments: creates the default list, plus any department a doctor already uses.
 * - Doctors: each gets a room ("OPD n") if they have none. Their old clinic fields are left in place, unused.
 * - Lab and pharmacy: the first active one (preferring one with staff) becomes the in-house "MedSync Lab" /
 *   "MedSync Pharmacy"; the others are deactivated. Lab and pharmacy staff are relinked to it, and open lab orders and
 *   medicine orders at a deactivated lab or pharmacy move to it, so nothing in progress is lost.
 * - Nurses: any nurse without departments is marked hospital-wide, so nobody loses access.
 */
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";

const DRY = process.argv.includes("--dry-run");
const say = (m: string) => console.log(`${DRY ? "[dry run] " : ""}${m}`);

async function main() {
  const cfn = new CloudFormationClient({});
  const out = (await cfn.send(new DescribeStacksCommand({ StackName: process.env.STACK_NAME ?? "MedSyncStack" }))).Stacks?.[0]?.Outputs ?? [];
  const names = JSON.parse(out.find((o) => o.OutputKey === "TableNames")?.OutputValue ?? "{}") as Record<string, string>;
  for (const [k, v] of Object.entries(names)) process.env[`TABLE_${k.toUpperCase()}`] = v;
  if (!names.Departments) throw new Error("The stack has no Departments table yet: deploy the backend first.");

  // Imported after the table names are in the environment.
  const { scan, putItem, updateItem } = await import("../lib/db.js");
  const { DEFAULT_DEPARTMENTS, slug } = await import("../lib/hospital.js");
  const now = new Date().toISOString();
  const write = async (fn: () => Promise<unknown>) => { if (!DRY) await fn(); };

  // ---- departments ----
  const existing = new Set((await scan<{ id: string }>("Departments")).map((d) => d.id));
  const doctors = await scan<any>("Doctors");
  const wanted = new Map(DEFAULT_DEPARTMENTS.map((d) => [d.name, d.description]));
  for (const d of doctors) if (d.specialty && !wanted.has(d.specialty)) wanted.set(d.specialty, "");
  for (const [name, description] of wanted) {
    if (existing.has(slug(name))) continue;
    say(`department + ${name}`);
    await write(() => putItem("Departments", { id: slug(name), name, description: description || undefined, active: true, createdAt: now }));
  }

  // ---- doctors: a room each ----
  const used = new Set(doctors.map((d) => d.room).filter(Boolean));
  let n = 1;
  for (const d of doctors.sort((a, b) => a.name.localeCompare(b.name))) {
    if (d.room) continue;
    while (used.has(`OPD ${n}`)) n++;
    const room = `OPD ${n}`; used.add(room);
    say(`doctor ${d.name} (${d.specialty}) -> ${room}`);
    await write(() => updateItem("Doctors", { id: d.id }, { room }));
  }

  // ---- lab and pharmacy: one in-house each ----
  const users = await scan<any>("Users");
  async function collapse(table: "Labs" | "Pharmacies", name: string, staffRole: "lab" | "pharmacy", linkKey: "labId" | "pharmacyId", orders: { table: "LabOrders" | "Orders"; key: "labId" | "pharmacyId"; nameKey: "labName" | "pharmacyName"; open: (o: any) => boolean }, extra: Record<string, unknown>) {
    const rows = await scan<any>(table);
    if (!rows.length) { say(`${table}: none yet (the admin can set it up in the app)`); return; }
    const keep = rows.find((r) => r.inHouse) ?? rows.filter((r) => r.active !== false).sort((a, b) => (b.staffIds?.length ?? 0) - (a.staffIds?.length ?? 0) || (a.createdAt ?? "").localeCompare(b.createdAt ?? ""))[0] ?? rows[0];
    const others = rows.filter((r) => r.id !== keep.id);
    const staff = users.filter((u) => u.role === staffRole);
    const staffIds = [...new Set([...(keep.staffIds ?? []), ...staff.map((u) => u.id)])];
    say(`${table}: keeping "${keep.name}" as ${name}; deactivating ${others.length}`);
    await write(() => updateItem(table, { id: keep.id }, { name, inHouse: true, active: true, staffIds, ...extra }));
    for (const o of others.filter((r) => r.active !== false || r.inHouse)) await write(() => updateItem(table, { id: o.id }, { active: false, inHouse: false }));
    for (const u of staff.filter((u) => u[linkKey] !== keep.id)) { say(`  relink ${staffRole} staff ${u.email}`); await write(() => updateItem("Users", { id: u.id }, { [linkKey]: keep.id })); }
    const otherIds = new Set(others.map((o) => o.id));
    for (const o of (await scan<any>(orders.table)).filter((o) => otherIds.has(o[orders.key]) && orders.open(o))) {
      say(`  move open ${orders.table} ${o.id} to ${name}`);
      await write(() => updateItem(orders.table, { id: o.id }, { [orders.key]: keep.id, [orders.nameKey]: name }));
    }
  }
  await collapse("Labs", "MedSync Lab", "lab", "labId", { table: "LabOrders", key: "labId", nameKey: "labName", open: (o) => !["Report ready", "Cancelled"].includes(o.status) }, {});
  await collapse("Pharmacies", "MedSync Pharmacy", "pharmacy", "pharmacyId", { table: "Orders", key: "pharmacyId", nameKey: "pharmacyName", open: (o) => !["Delivered", "Collected", "Cancelled", "Declined"].includes(o.status) }, { delivery: true });

  // ---- nurses keep access ----
  for (const u of users.filter((u) => u.role === "admin_nurse" && !u.allDepartments && !u.departments?.length)) {
    say(`nurse ${u.email} -> hospital-wide`);
    await write(() => updateItem("Users", { id: u.id }, { allDepartments: true, departments: [] }));
  }
  say("done");
}
main().catch((e) => { console.error(e); process.exit(1); });
