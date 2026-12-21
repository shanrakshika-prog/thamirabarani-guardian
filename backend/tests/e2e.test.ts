// Full workflow test against a running API + migrated database with a seeded admin.
// Run: API_URL=http://localhost:4000 SEED_ADMIN_EMAIL=... SEED_ADMIN_PASSWORD=... npm test
import test from "node:test";
import assert from "node:assert/strict";
const API = (process.env.API_URL ?? "http://localhost:4000") + "/api";
class Client {
  cookie = "";
  async call(path: string, method = "GET", body?: any, form?: FormData) {
    const r = await fetch(API + path, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), cookie: this.cookie }, body: form ?? (body ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get("set-cookie"); if (sc) this.cookie = sc.split(";")[0];
    const ct = r.headers.get("content-type") ?? ""; return { status: r.status, data: ct.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()) as any };
  }
}
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const photo = () => { const f = new FormData(); f.append("photo", new Blob([png], { type: "image/png" }), "a.png"); return f; };
const id = Date.now(), pw = "Passw0rdTest!";
const reg = async (n: string) => { const c = new Client(); const r = await c.call("/auth/register", "POST", { fullName: n, email: `${n}${id}@test.org`, password: pw }); assert.equal(r.status, 201); return { c, id: r.data.user.id as string }; };

test("full platform workflow", async () => {
  const admin = new Client();
  assert.equal((await admin.call("/auth/admin/login", "POST", { email: process.env.SEED_ADMIN_EMAIL, password: process.env.SEED_ADMIN_PASSWORD })).status, 200);
  const leader = await reg("leader"), vol = await reg("volunteer"), member = await reg("member");
  assert.equal((await vol.c.call("/admin/stats")).status, 403, "non-admin blocked from admin API");

  // user workflow: report with photo + GPS, track
  const f = photo(); Object.entries({ latitude: "8.7139", longitude: "77.7567", category: "PLASTIC", wasteVolume: "3" }).forEach(([k, v]) => f.append(k, v));
  const rep = await vol.c.call("/reports", "POST", undefined, f); assert.equal(rep.status, 201);
  assert.equal((await vol.c.call("/reports/mine")).data.items.length, 1);
  const bad = new FormData(); bad.append("photo", new Blob(["not an image"], { type: "image/png" }), "x.png"); ["latitude", "longitude", "category"].forEach((k, i) => bad.append(k, ["8.8", "77.8", "FOOD"][i]));
  assert.equal((await vol.c.call("/reports", "POST", undefined, bad)).status, 415, "fake image rejected");

  // group workflow
  const g = await leader.c.call("/groups", "POST", { name: "Test Group " + id, type: "NSS" }); assert.equal(g.status, 201);
  const gid = g.data.group.id; assert.equal((await leader.c.call("/auth/me")).data.user.role, "GROUP_LEADER");
  const inv = await leader.c.call(`/groups/${gid}/invitations`, "POST", { days: 7 }); const token = inv.data.invitation.token;
  assert.equal((await member.c.call(`/invitations/${token}/request`, "POST", {})).status, 201);
  assert.equal((await member.c.call(`/groups/${gid}/requests`)).status, 403, "non-leader cannot read requests");
  const pend = await leader.c.call(`/groups/${gid}/requests`);
  assert.equal((await leader.c.call(`/groups/${gid}/requests/${pend.data.items[0].id}/decision`, "POST", { approve: true })).status, 200);
  assert.equal((await member.c.call(`/groups/${gid}/members`)).status, 200);

  // campaign workflow
  assert.equal((await admin.call(`/reports/${rep.data.report.id}/status`, "PATCH", { status: "VERIFIED" })).status, 200);
  const sat = new Date(); sat.setDate(sat.getDate() + ((6 - sat.getDay() + 7) % 7 || 7)); sat.setHours(9, 0, 0, 0); const end = new Date(+sat + 3 * 36e5);
  const camp = await admin.call("/campaigns", "POST", { title: "River Cleaning " + id, reportIds: [rep.data.report.id], startsAt: sat, endsAt: end, capacity: 5, safetyInstructions: "Wear gloves and boots.", timeSlots: ["09:00-12:00"] });
  assert.equal(camp.status, 201); const cid = camp.data.campaign.id;
  const rsv = await leader.c.call(`/campaigns/${cid}/reservations`, "POST", { groupId: gid, preferredStart: sat, preferredEnd: end, slot: "09:00-12:00", expectedVolunteers: 3 }); assert.equal(rsv.status, 201);
  assert.equal((await leader.c.call(`/campaigns/reservations/${rsv.data.reservation.id}/decision`, "POST", { decision: "APPROVE" })).status, 403, "leader cannot approve own reservation");
  assert.equal((await admin.call(`/campaigns/reservations/${rsv.data.reservation.id}/decision`, "POST", { decision: "APPROVE" })).status, 200);
  assert.equal((await vol.c.call(`/campaigns/${cid}/join`, "POST", {})).status, 201); // non-member
  assert.equal((await vol.c.call(`/campaigns/${cid}/join`, "POST", {})).status, 409, "duplicate request blocked");
  assert.equal((await vol.c.call(`/campaigns/${cid}/requests/decision`, "POST", { userIds: [vol.id], approve: true })).status, 403, "volunteer cannot approve self");
  assert.equal((await leader.c.call(`/campaigns/${cid}/requests/decision`, "POST", { userIds: [vol.id], approve: true })).status, 200);
  assert.equal((await vol.c.call(`/groups/${gid}/members`)).status, 403, "participation did not add group membership");

  // attendance
  const qr = (await vol.c.call("/campaigns/participations/mine")).data.tickets[0].qrToken;
  assert.equal((await vol.c.call(`/campaigns/${cid}/attendance/scan`, "POST", { qrToken: qr, action: "CHECK_IN" })).status, 403, "volunteer cannot self-mark");
  assert.equal((await leader.c.call(`/campaigns/${cid}/attendance/scan`, "POST", { qrToken: qr, action: "CHECK_IN" })).status, 200);
  assert.equal((await leader.c.call(`/campaigns/${cid}/attendance/scan`, "POST", { qrToken: qr, action: "CHECK_IN" })).status, 409, "duplicate check-in blocked");
  assert.equal((await leader.c.call(`/campaigns/${cid}/attendance/scan`, "POST", { qrToken: qr, action: "CHECK_OUT" })).status, 200);
  assert.equal((await leader.c.call(`/campaigns/${cid}/attendance/${vol.id}`, "PUT", { checkInAt: sat, checkOutAt: new Date(+sat + 2 * 36e5), reason: "Scanner offline at start" })).status, 200);
  assert.equal((await leader.c.call(`/campaigns/${cid}/attendance/verify`, "POST", {})).data.verified, 1);

  // completion
  const cf = new FormData(); cf.append("description", "Cleared plastic waste along the bank."); cf.append("actualDate", sat.toISOString()); cf.append("durationHours", "2"); cf.append("wasteKg", "40");
  for (const k of ["before", "after"]) cf.append(k, new Blob([png], { type: "image/png" }), k + ".png");
  assert.equal((await leader.c.call(`/campaigns/${cid}/completion`, "POST", undefined, cf)).status, 201);
  assert.equal((await leader.c.call(`/certificates/campaign/${cid}/eligible`)).status, 409, "certificates locked until verification");
  assert.equal((await admin.call(`/campaigns/${cid}/completion/verify`, "POST", { approve: true })).status, 200);

  // certificates
  const el = await leader.c.call(`/certificates/campaign/${cid}/eligible`); assert.equal(el.data.items.length, 1);
  assert.equal((await vol.c.call(`/certificates/campaign/${cid}/decisions`, "POST", { decisions: [{ userId: vol.id, approve: true }] })).status, 403);
  assert.equal((await leader.c.call(`/certificates/campaign/${cid}/decisions`, "POST", { decisions: [{ userId: vol.id, approve: true }] })).status, 200);
  const mine = (await vol.c.call("/certificates/mine")).data.items; assert.equal(mine.length, 1);
  const pdf = await vol.c.call(`/certificates/${mine[0].id}/pdf`); assert.equal(pdf.status, 200); assert.equal(pdf.data.subarray(0, 4).toString(), "%PDF");
  const v = await new Client().call(`/verify/${mine[0].serial}`); assert.equal(v.data.valid, true); assert.equal(v.data.email, undefined, "no private data");
  assert.equal((await admin.call(`/certificates/${mine[0].id}/revoke`, "POST", {})).status, 200);
  assert.equal((await new Client().call(`/verify/${mine[0].serial}`)).data.valid, false);

  // admin
  const st = await admin.call("/admin/stats"); assert.equal(st.status, 200); assert.ok(st.data.reports >= 1);
  assert.equal((await admin.call("/admin/analytics")).status, 200);
  assert.ok((await admin.call("/admin/audit-logs")).data.items.length > 0);
});
