import 'reflect-metadata';
import * as dotenv from 'dotenv';
dotenv.config();
process.env.DISABLE_SCHEDULER = 'true';
import { NestFactory } from '@nestjs/core';
import * as bcrypt from 'bcryptjs';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { AdminService } from '../admin/admin.service';
import { AuthService } from '../auth/auth.service';
import { addDays, addMonths, monthStart, today } from '../common/util';
import { Bed, BookingRequest, Property, Room, Stay, User } from '../entities';
import { BillingService } from '../property/billing.service';
import { BookingsService } from '../property/bookings.service';
import { InventoryService } from '../property/inventory.service';
import { OpsService } from '../property/ops.service';
import { StaysService } from '../property/stays.service';

/**
 * Demo data. Goes through the same services as the API so ledgers, receipts and
 * allocations are produced by the real business rules.
 * Safe to re-run: it exits if the demo admin already exists.
 */
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const ds = app.get(DataSource);
  const users = ds.getRepository(User);
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || 'admin@hostel.local').toLowerCase();
  if (await users.findOne({ where: { email: adminEmail } })) { console.log('Seed data already present — nothing to do.'); await app.close(); return; }

  const admin = await users.save(users.create({ email: adminEmail, name: 'Platform Admin', role: 'PLATFORM_ADMIN', status: 'ACTIVE', passwordHash: await bcrypt.hash(process.env.SEED_ADMIN_PASSWORD || 'Admin@12345', 11) }));
  const auth = app.get(AuthService), adm = app.get(AdminService), inv = app.get(InventoryService), bk = app.get(BookingsService),
    stays = app.get(StaysService), billing = app.get(BillingService), ops = app.get(OpsService);

  // ---- Owner onboarding: apply → admin approves → purchase recorded → property assigned
  await auth.register({ name: 'Rahul Mehta', email: 'owner@demo.com', phone: '9876543210', password: 'Owner@12345', role: 'OWNER', businessName: 'Sunrise Hostels LLP', address: '12 MG Road', city: 'Pune' });
  await auth.register({ name: 'Neha Kapoor', email: 'newowner@demo.com', phone: '9811122233', password: 'Owner@12345', role: 'OWNER', businessName: 'Kapoor Stays', address: '4 Park Street', city: 'Kolkata', notes: 'Planning a 40-bed PG near the IT park.' });
  const owner = await users.findOneOrFail({ where: { email: 'owner@demo.com' } });
  const app1 = await ds.getRepository('OwnerApplication').findOneOrFail({ where: { userId: owner.id } }) as any;
  await adm.decideApplication(app1.id, { decision: 'APPROVE' }, admin);
  const purchase = await adm.createPurchase({ ownerId: owner.id, propertyLabel: 'Sunrise PG — Koregaon Park', amount: 45000, quotationRef: 'Q-2026-014', invoiceRef: 'INV-2026-031', paymentStatus: 'PAID', supportContact: 'support@example.com', coveredScope: 'All delivered modules per approved SRS v3.0', exclusions: 'New features, third-party outages, unauthorized modifications' }, admin);
  const prop = await adm.createProperty({ ownerId: owner.id, purchaseId: purchase.id, name: 'Sunrise PG', address: '24 Lane 5, Koregaon Park', city: 'Pune', type: 'PG', phone: '9876543210' }, admin);
  await adm.updatePurchase(purchase.id, { deliveryDate: addDays(today(), -60), acceptanceDate: addDays(today(), -45) }, admin);
  await adm.createFeature({ title: 'WhatsApp reminders for overdue rent', description: 'Send automatic WhatsApp reminders 2 days before and after the due date.', kind: 'ENHANCEMENT', status: 'QUOTED', estimateDays: 6, quoteAmount: 12000, propertyId: prop.id }, admin);
  await adm.createCase({ title: 'Receipt PDF logo missing', description: 'Owner asked for their logo on printed receipts.', priority: 'LOW', propertyId: prop.id });

  const P = await ds.getRepository(Property).findOneOrFail({ where: { id: prop.id } });
  await inv.updateProfile(P, { description: 'A calm, well-managed PG five minutes from Koregaon Park with home-style meals, fast Wi-Fi and 24x7 security. Ideal for working professionals and students.', amenities: ['Wi-Fi', 'Meals', 'Laundry', 'Power backup', 'CCTV', 'Hot water', 'Housekeeping'], rules: 'No smoking inside. Visitors until 9 PM. Quiet hours after 11 PM.', whatsapp: '9876543210', genderType: 'ANY', latitude: 18.5362, longitude: 73.8939 } as any, owner);
  await inv.updateSettings(P, { dueDay: 5, graceDays: 3, lateFee: 200, depositMonths: 1, bookingAdvance: 2000, reservationHours: 48, noticeDays: 30, utilityMethod: 'EQUAL_PER_RESIDENT', reminderEnabled: true, reminderDaysBefore: 3, agreementRequired: true, agreementText: 'HOUSE RULES & RESIDENT AGREEMENT\n\n1. Rent is due by the 5th of every month. A late fee applies after the grace period.\n2. The security deposit is refundable at checkout after deducting damages and dues.\n3. Guests are allowed in common areas until 9 PM and must be logged at reception.\n4. Quiet hours are 10 PM to 6 AM.\n5. Smoking, alcohol and cooking in rooms are not allowed.\n6. A 30-day notice is required before moving out.\n7. The management may enter rooms for maintenance with prior notice.\n\nBy accepting, you confirm that you have read and agree to these rules.', payInstructions: 'UPI: sunrisepg@upi  ·  Bank: HDFC 50100123456789, IFSC HDFC0000123 (Sunrise Hostels LLP)', visitorLogEnabled: true } as any, owner);

  // ---- Inventory
  const f0 = await inv.createFloor(P, { name: 'Ground floor', position: 0 });
  const f1 = await inv.createFloor(P, { name: 'First floor', position: 1 });
  const mk = (floorId: string, number: string, capacity: number, rent: number, type?: string) => inv.createRoom(P, { floorId, number, capacity, rent, type, amenities: capacity <= 2 ? ['AC'] : [] }, owner);
  await mk(f0.id, '101', 3, 6000); await mk(f0.id, '102', 2, 7500); await mk(f0.id, '103', 1, 11000, 'SINGLE');
  await mk(f1.id, '201', 3, 6000); await mk(f1.id, '202', 2, 7500); await mk(f1.id, '203', 4, 5000, 'DORM');
  const bedOf = async (room: string, label: string) => (await ds.query(`SELECT b.id FROM bed b JOIN room r ON r.id=b."roomId" WHERE r."propertyId"=$1 AND r.number=$2 AND b.label=$3`, [P.id, room, label]))[0].id;

  await inv.updateProfile(P, { listed: true } as any, owner); // publish for public discovery

  // ---- Staff
  const s1 = await inv.addStaff(P, { name: 'Anita Reception', email: 'reception@demo.com', template: 'RECEPTION', tempPassword: 'Staff@12345' }, owner);
  await inv.addStaff(P, { name: 'Vikram Accounts', email: 'accounts@demo.com', template: 'ACCOUNTS', tempPassword: 'Staff@12345' }, owner);
  const hk = await inv.addStaff(P, { name: 'Sunita Housekeeping', email: 'housekeeping@demo.com', template: 'HOUSEKEEPING', tempPassword: 'Staff@12345' }, owner);

  // ---- Residents (walk-in admissions in the past)
  const people = [
    ['Aarav Sharma', 'resident@demo.com', '9000000001', '101', 'A', 6000, -75], ['Priya Nair', 'priya@demo.com', '9000000002', '101', 'B', 6000, -75],
    ['Rohan Gupta', 'rohan@demo.com', '9000000003', '102', 'A', 7500, -50], ['Sneha Iyer', 'sneha@demo.com', '9000000004', '103', 'A', 11000, -40],
    ['Karan Singh', 'karan@demo.com', '9000000005', '201', 'A', 6000, -20],
  ] as const;
  const stayIds: Record<string, string> = {};
  for (const [name, email, phone, room, bed, rent, offset] of people) {
    const r = await stays.checkIn(P, { name, email, phone, tempPassword: 'Resident@12345', bedId: await bedOf(room, bed), rent, deposit: rent, depositReceived: rent, depositMode: 'UPI', checkInDate: addDays(today(), offset), emergencyName: 'Family contact', emergencyPhone: '9100000000', idProofType: 'Aadhaar' }, owner);
    stayIds[email] = r.stay.id;
  }

  // ---- Billing: three periods; some paid, some partial, some overdue
  const m0 = monthStart(today()); const m1 = addMonths(m0, -1); const m2 = addMonths(m0, -2);
  const eom = (m: string) => addDays(addMonths(m, 1), -1);
  const gen = (start: string, due: string, util: number) => billing.generate(P, { periodStart: start, periodEnd: eom(start), dueDate: due, includeRent: true, utility: { method: 'EQUAL_PER_RESIDENT', totalAmount: util, description: 'Electricity' } }, owner);
  await gen(m2, addDays(m2, 4), 4200); await gen(m1, addDays(m1, 4), 4800); await gen(m0, addDays(m0, 14), 3900);
  const bills = await ds.query(`SELECT b.id, b.number, b."dueDate", b.total, s.id AS "stayId", u.email FROM bill b JOIN stay s ON s.id=b."stayId" JOIN "user" u ON u.id=s."residentId" WHERE b."propertyId"=$1 ORDER BY b."dueDate"`, [P.id]);
  const forEmail = (e: string) => bills.filter((b) => b.email === e);
  // Aarav pays everything due so far; Priya pays one bill partially; Rohan reports a UPI payment awaiting verification
  for (const b of forEmail('resident@demo.com').filter((b) => b.dueDate < m0)) await billing.record(P, { stayId: b.stayId, mode: 'UPI', amount: +b.total, reference: 'UPI' + Math.floor(Math.random() * 1e9), billId: b.id }, owner);
  const pb = forEmail('priya@demo.com')[0]; await billing.record(P, { stayId: pb.stayId, mode: 'CASH', amount: 3000, billId: pb.id, note: 'Part payment' }, owner);
  const rohan = await users.findOneOrFail({ where: { email: 'rohan@demo.com' } });
  await billing.claim(rohan, { propertyId: P.id, mode: 'UPI', amount: 7500, reference: 'UPI-4821-9937', note: 'Paid via GPay' });
  await billing.record(P, { stayId: forEmail('sneha@demo.com')[0].stayId, mode: 'CASH', amount: 2000, category: 'PREPAYMENT', note: 'Advance rent' }, owner);
  await billing.markOverdue();

  // ---- Expenses
  for (const [category, amount, payee, d] of [['Electricity', 12900, 'MSEDCL', -9], ['Water', 1800, 'Tanker supplier', -12], ['Repairs', 2400, 'Local plumber', -6], ['Cleaning', 3500, 'CleanPro', -4], ['Supplies', 5200, 'Grocery wholesale', -3], ['Internet', 1499, 'Airtel Fiber', -15], ['Staff', 18000, 'Cook & caretaker', -2]] as const)
    await billing.createExpense(P, { category, amount, date: addDays(today(), d), payee, mode: 'UPI' }, owner);

  // ---- Operations
  const aarav = await users.findOneOrFail({ where: { email: 'resident@demo.com' } });
  const priya = await users.findOneOrFail({ where: { email: 'priya@demo.com' } });
  const i1 = await ops.raise(P, aarav, { category: 'Wi-Fi / Internet', title: 'Wi-Fi is very slow in the evening', description: 'Speed drops below 2 Mbps from 8 PM. Tough for video calls.', urgency: 'HIGH' });
  const i2 = await ops.raise(P, priya, { category: 'Plumbing', title: 'Tap leaking in bathroom', description: 'The tap near the shower keeps dripping.', urgency: 'NORMAL' });
  await ops.update(P, i2.id, { assigneeId: owner.id, status: 'IN_PROGRESS', targetDate: addDays(today(), 2) }, owner);
  await ops.comment(P.id, i2.id, owner, { body: 'Plumber is visiting tomorrow morning.' }, {});
  await ops.comment(P.id, i1.id, owner, { body: 'Checked with ISP — ticket raised. Will update you.', internal: false }, {});
  const room101 = await ds.getRepository(Room).findOneOrFail({ where: { propertyId: P.id, number: '203' } });
  await ops.createTask(P, { title: 'Deep clean common bathrooms', area: 'BATHROOM', priority: 'NORMAL', dueAt: new Date(Date.now() + 6 * 3600_000).toISOString(), recurrence: 'WEEKLY', assigneeId: hk.userId }, owner);
  await ops.createTask(P, { title: 'Sweep & mop staircase', area: 'COMMON', priority: 'LOW', dueAt: new Date(Date.now() - 3 * 3600_000).toISOString(), assigneeId: hk.userId }, owner);
  await ops.createTask(P, { title: 'Dust & clean room 203', area: 'ROOM', roomId: room101.id, priority: 'LOW', dueAt: new Date(Date.now() + 26 * 3600_000).toISOString() }, owner);
  await ops.publishNotice(P, { title: 'Water supply maintenance on Sunday', message: 'Water supply will be off from 10 AM to 1 PM this Sunday for tank cleaning. Please store water in advance.', audience: 'RESIDENTS' }, owner);
  await ops.publishNotice(P, { title: 'Fire safety drill — attendance required', message: 'A mandatory fire-safety drill will be held this Saturday at 6 PM in the courtyard. Please acknowledge this notice.', audience: 'RESIDENTS', critical: true }, owner);
  await ops.addVisitor(P, { visitorName: 'Ramesh Sharma', purpose: 'Family visit', residentStayId: stayIds['resident@demo.com'] }, owner);

  // ---- Prospects & a booking
  await auth.register({ name: 'Ishita Verma', email: 'prospect@demo.com', phone: '9822000001', password: 'Prospect@12345', role: 'PROSPECT' });
  await auth.register({ name: 'Manish Patel', email: 'manish@demo.com', phone: '9822000002', password: 'Prospect@12345', role: 'PROSPECT' });
  const ishita = await users.findOneOrFail({ where: { email: 'prospect@demo.com' } });
  const manish = await users.findOneOrFail({ where: { email: 'manish@demo.com' } });
  const bkg1 = await bk.create(ishita, { propertyId: P.id, moveInDate: addDays(today(), 10), sharing: 2, contactPhone: '9822000001', message: 'Prefer a 2-sharing AC room.' });
  const bkg2 = await bk.create(manish, { propertyId: P.id, moveInDate: addDays(today(), 7), sharing: 3, contactPhone: '9822000002' });
  await bk.decide(P, bkg2.id, { decision: 'APPROVE', bedId: await bedOf('201', 'B'), quotedRent: 6000, advanceAmount: 2000, note: 'Bed near the window — welcome!' }, owner);

  await adm.createFeature({ title: 'Resident roommate directory', description: 'Show roommate first names to residents (opt-in).', kind: 'ENHANCEMENT', status: 'SUBMITTED' }, admin);
  console.log('\nSeed complete. Demo logins (password in brackets):');
  console.log('  Admin      admin@hostel.local        [Admin@12345]');
  console.log('  Owner      owner@demo.com            [Owner@12345]');
  console.log('  Pending    newowner@demo.com         [Owner@12345]  (awaiting admin approval)');
  console.log('  Staff      reception@demo.com        [Staff@12345]  (also accounts@demo.com, housekeeping@demo.com)');
  console.log('  Resident   resident@demo.com         [Resident@12345]  (also priya@, rohan@, sneha@, karan@demo.com)');
  console.log('  Prospect   prospect@demo.com         [Prospect@12345]  (manish@demo.com has an offer to accept)');
  await app.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
