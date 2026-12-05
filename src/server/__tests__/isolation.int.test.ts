import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/server/db/client";
import { withTenant } from "@/server/db/tenant";
import { resolveActor } from "@/server/auth/actor";
import { auth } from "@/server/auth/auth";
import { ForbiddenError, type Actor } from "@/server/security/permissions";
import { gstinCheckChar } from "@/lib/validation/india";
import {
  addMember,
  changeMemberRole,
  createOrganization,
  listMembers,
} from "@/server/services/organization.service";
import {
  getBusinessProfile,
  revealPan,
  updateBusinessProfile,
} from "@/server/services/business-profile.service";
import {
  listInvoices,
  listMyInvoices,
  listProducts,
  updateInvoiceNotes,
} from "@/server/services/invoice.service";

const owner = process.env.TEST_DATABASE_URL
  ? createDb(process.env.TEST_DATABASE_URL)
  : (null as never); // superuser: seeding only
const profile = (state: string, pan: string, extra = {}) => {
  const g14 = `${state}${pan}1Z`;
  return {
    legalName: `Biz ${state}`,
    businessType: "PRIVATE_LIMITED",
    gstin: g14 + gstinCheckChar(g14),
    pan,
    addressLine1: "1 Road",
    city: "Town",
    stateCode: state,
    pincode: "390001",
    contactEmail: `b${state}@x.in`,
    contactPhone: "9876543210",
    ...extra,
  };
};
const mkUser = (email: string, persona: string) =>
  owner.user.create({ data: { name: email, email, persona: persona as never } });
const D = (s: string) => new Date(s);
let A = "",
  B = "",
  ownerA: Actor,
  accA: Actor,
  staffA: Actor,
  ownerB: Actor,
  cust: Actor,
  admin: Actor,
  auditor: Actor;
const ids: Record<string, string> = {};
const PAN_A = "ABCDE1234F";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "tenant isolation, roles and privacy (real PostgreSQL + RLS)",
  () => {
    beforeAll(async () => {
      const [uA, uAcc, uStaff, uB, uC, uAdm, uAud] = await Promise.all([
        mkUser("owner-a@x.in", "RETAILER"),
        mkUser("acc-a@x.in", "RETAILER"),
        mkUser("staff-a@x.in", "RETAILER"),
        mkUser("owner-b@x.in", "SUPPLIER"),
        mkUser("cust@x.in", "CUSTOMER"),
        mkUser("admin@x.in", "ADMIN"),
        mkUser("auditor@x.in", "AUDITOR"),
      ]);
      A = await createOrganization({ userId: uA.id, persona: "RETAILER" }, profile("24", PAN_A));
      B = await createOrganization(
        { userId: uB.id, persona: "SUPPLIER" },
        profile("27", "PQRST6789K"),
      );
      ownerA = (await resolveActor(uA.id))!;
      await addMember(ownerA, A, { email: "acc-a@x.in", role: "ACCOUNTANT" });
      await addMember(ownerA, A, { email: "staff-a@x.in", role: "STAFF" });
      [accA, staffA, ownerB, cust, admin] = (await Promise.all(
        [uAcc.id, uStaff.id, uB.id, uC.id, uAdm.id].map((i) => resolveActor(i)),
      )) as Actor[];
      // An admin who ALSO has a membership row must still get nothing.
      await owner.membership.create({ data: { orgId: A, userId: uAdm.id, role: "OWNER" } });
      admin = (await resolveActor(uAdm.id))!;
      await owner.auditEngagement.create({
        data: {
          orgId: A,
          auditorUserId: uAud.id,
          periodStart: D("2025-04-01"),
          periodEnd: D("2026-03-31"),
          scopes: ["sales"],
          status: "ACTIVE",
          grantedBy: uA.id,
        },
      });
      auditor = (await resolveActor(uAud.id))!;

      const seed = async (org: string, tag: string, by: string, custUser?: string) => {
        const c = await owner.customer.create({ data: { orgId: org, name: `Customer ${tag}` } });
        await owner.supplier.create({ data: { orgId: org, name: `Supplier ${tag}` } });
        await owner.product.create({
          data: {
            orgId: org,
            sku: `SKU-${tag}`,
            name: `Widget ${tag}`,
            salePricePaise: 5000n,
            purchasePricePaise: 3000n,
            gstRateBp: 1800,
          },
        });
        const mk = (n: string, kind: "SALES" | "PURCHASE", date: string, extra = {}) =>
          owner.invoice.create({
            data: {
              orgId: org,
              kind,
              number: n,
              status: "DRAFT",
              issueDate: D(date),
              subtotalPaise: 100000n,
              taxPaise: 18000n,
              totalPaise: 118000n,
              createdBy: by,
              customerId: c.id,
              ...extra,
            },
          });
        const inv = await mk(
          `${tag}-1`,
          "SALES",
          "2025-06-10",
          custUser ? { customerUserId: custUser } : {},
        );
        await mk(`${tag}-OLD`, "SALES", "2024-01-10"); // outside the auditor period
        await mk(`${tag}-P1`, "PURCHASE", "2025-07-01");
        await owner.invoiceItem.create({
          data: {
            orgId: org,
            invoiceId: inv.id,
            lineNo: 1,
            description: "x",
            quantity: 1,
            unitPricePaise: 100000n,
            taxRateBp: 1800,
            taxablePaise: 100000n,
            taxPaise: 18000n,
            totalPaise: 118000n,
          },
        });
        const acct = await owner.ledgerAccount.create({
          data: { orgId: org, code: "1000", name: `Cash ${tag}`, type: "ASSET" },
        });
        const sales = await owner.ledgerAccount.create({
          data: { orgId: org, code: "4000", name: `Sales ${tag}`, type: "INCOME" },
        });
        // Day 4: ledger lines belong to a balanced journal (FK + deferred balance check), written in one transaction.
        await owner.journal.create({
          data: {
            orgId: org, eventType: "SALES_INVOICE_ISSUED", sourceType: "test", sourceId: inv.id, entryDate: D("2025-06-10"), postedBy: by,
            entries: {
              create: [
                { orgId: org, accountId: acct.id, entryDate: D("2025-06-10"), debitPaise: 118000n, createdBy: by },
                { orgId: org, accountId: sales.id, entryDate: D("2025-06-10"), creditPaise: 118000n, createdBy: by },
              ],
            },
          },
        });
        return inv.id;
      };
      ids.invA = await seed(A, "A", uA.id, uC.id);
      ids.invB = await seed(B, "B", uB.id);
      cust = (await resolveActor(uC.id))!;
    });
    afterAll(async () => {
      await owner?.$disconnect();
    });

    const ctx = (o: string, mode: "member" | "auditor" = "member") => ({
      userId: "00000000-0000-4000-8000-0000000000aa",
      orgId: o,
      mode,
    });

    describe("PostgreSQL RLS (queries with NO application-level org filter)", () => {
      it("unfiltered reads only return the active org's rows", async () => {
        const r = await withTenant(ctx(A), async (tx) => ({
          invoices: await tx.invoice.count(),
          customers: await tx.customer.findMany(),
          suppliers: await tx.supplier.count(),
          products: await tx.product.findMany(),
          ledger: await tx.ledgerEntry.count(),
          accounts: await tx.ledgerAccount.findMany(),
        }));
        expect(r.invoices).toBe(3);
        expect(r.suppliers).toBe(1);
        expect(r.ledger).toBe(2);
        expect(r.customers.map((c) => c.name)).toEqual(["Customer A"]);
        expect(r.products.map((p) => p.sku)).toEqual(["SKU-A"]);
        expect(r.accounts.map((a) => a.name).sort()).toEqual(["Cash A", "Sales A"]);
      });
      it("another org's row is invisible by id (cannot be inferred as existing)", async () => {
        await withTenant(ctx(A), async (tx) => {
          expect(await tx.invoice.findUnique({ where: { id: ids.invB } })).toBeNull();
          expect(await tx.invoice.count({ where: { number: "B-1" } })).toBe(0);
        });
      });
      it("cannot update or delete another org's rows", async () => {
        await withTenant(ctx(A), async (tx) => {
          expect(
            (await tx.invoice.updateMany({ where: { id: ids.invB }, data: { notes: "pwned" } }))
              .count,
          ).toBe(0);
          expect((await tx.invoice.deleteMany({ where: { id: ids.invB } })).count).toBe(0);
        });
        expect(
          (await owner.invoice.findUniqueOrThrow({ where: { id: ids.invB } })).notes,
        ).toBeNull();
      });
      it("cannot insert rows into another org", async () => {
        await expect(
          withTenant(ctx(A), (tx) => tx.customer.create({ data: { orgId: B, name: "planted" } })),
        ).rejects.toThrow();
      });
      it("no context means no rows", async () => {
        const n = await withTenant(
          { userId: "00000000-0000-4000-8000-0000000000bb", mode: "none" },
          (tx) => tx.invoice.count(),
        );
        expect(n).toBe(0);
      });
      it("auditor mode is read-only at the database level", async () => {
        await withTenant(ctx(A, "auditor"), async (tx) => {
          expect(await tx.invoice.count()).toBe(3);
          expect((await tx.invoice.updateMany({ data: { notes: "x" } })).count).toBe(0);
          await expect(tx.customer.create({ data: { orgId: A, name: "x" } })).rejects.toThrow();
        });
      });
      it("customer self-access: only their own invoice/items across sellers, read-only", async () => {
        await withTenant({ userId: cust.userId, mode: "none" }, async (tx) => {
          expect((await tx.invoice.findMany()).map((i) => i.number)).toEqual(["A-1"]);
          expect(await tx.invoiceItem.count()).toBe(1);
          expect(await tx.customer.count()).toBe(0);
          expect((await tx.invoice.updateMany({ data: { notes: "x" } })).count).toBe(0);
        });
      });
      it("audit_logs is append-only (app role and owner)", async () => {
        await withTenant(ctx(A), async (tx) => {
          await expect(tx.$executeRaw`UPDATE audit_logs SET action = 'tampered'`).rejects.toThrow();
        });
        await expect(owner.$executeRawUnsafe(`DELETE FROM audit_logs`)).rejects.toThrow(
          /append-only/,
        );
      });
      it("DB refuses to store a mock/format-only check as PROVIDER_VERIFIED", async () => {
        await expect(
          owner.$executeRawUnsafe(
            `UPDATE business_profiles SET "verificationState"='PROVIDER_VERIFIED' WHERE "orgId"='${A}'`,
          ),
        ).rejects.toThrow();
      });
      it("runtime role is not a superuser and cannot bypass RLS", async () => {
        const r = await withTenant(
          ctx(A),
          (tx) =>
            tx.$queryRaw<
              { rolsuper: boolean; rolbypassrls: boolean }[]
            >`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
        );
        expect(r[0]).toEqual({ rolsuper: false, rolbypassrls: false });
      });
    });

    describe("services: authorization + field-level privacy", () => {
      it("org A cannot read org B's invoices or profile through the services", async () => {
        await expect(listInvoices(ownerA, B)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(getBusinessProfile(ownerA, B)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(listProducts(ownerA, B)).rejects.toBeInstanceOf(ForbiddenError);
      });
      it("editing another org's invoice id from your own org does nothing and reveals nothing", async () => {
        expect(await updateInvoiceNotes(ownerA, A, ids.invB, "x")).toBeNull();
        expect((await owner.invoice.findUniqueOrThrow({ where: { id: ids.invB } })).version).toBe(
          1,
        );
      });
      it("purchase (cost) prices are hidden from roles without purchases:read", async () => {
        const staff = await listProducts(staffA, A),
          acc = await listProducts(accA, A);
        expect(staff[0]).not.toHaveProperty("purchasePricePaise");
        expect(acc[0].purchasePricePaise).toBe(3000n);
        expect(await listProducts(ownerB, B)).toHaveLength(1);
      });
      it("PAN: stored encrypted, masked for Owner/Accountant, absent for Staff, reveal is audited", async () => {
        const raw = await owner.businessProfile.findUniqueOrThrow({ where: { orgId: A } });
        expect(raw.panEncrypted).toBeTruthy();
        expect(raw.panEncrypted).not.toContain(PAN_A.slice(0, 5));
        expect(raw.panLast4).toBe("234F");
        expect((await getBusinessProfile(ownerA, A))!.panMasked).toMatch(/234F$/);
        expect((await getBusinessProfile(accA, A))!.panMasked).toMatch(/234F$/);
        expect(await getBusinessProfile(staffA, A)).not.toHaveProperty("panMasked");
        await expect(revealPan(staffA, A)).rejects.toBeInstanceOf(ForbiddenError);
        expect(await revealPan(accA, A)).toBe(PAN_A);
        expect(
          await owner.auditLog.count({
            where: { orgId: A, action: "business_profile.pan_revealed" },
          }),
        ).toBe(1);
      });
      it("verification is never presented as verified without a real provider", async () => {
        const p = (await getBusinessProfile(ownerA, A))!;
        expect(p.verification.state).toBe("NOT_VERIFIED");
        expect(p.verification.label).toBe("Not verified");
      });
      it("business-profile changes are audited without leaking PAN or secrets; accountants cannot change PAN", async () => {
        await expect(updateBusinessProfile(accA, A, profile("24", PAN_A))).rejects.toBeInstanceOf(
          ForbiddenError,
        );
        await updateBusinessProfile(ownerA, A, profile("24", PAN_A, { city: "Vadodara" }));
        const logs = await owner.auditLog.findMany({
          where: { orgId: A, action: "business_profile.updated" },
        });
        expect(logs).toHaveLength(1);
        const text = JSON.stringify(logs);
        expect(text).not.toContain(PAN_A);
        expect(text).not.toContain("panEncrypted");
        expect(text).not.toContain("24ABCDE1234F1Z6");
        expect((logs[0].after as { changedFields: string[] }).changedFields).toEqual(
          expect.arrayContaining(["city", "pan"]),
        );
      });
      it("role changes: staff forbidden; owner allowed; audited with before/after; last owner protected", async () => {
        await expect(
          changeMemberRole(staffA, A, { userId: accA.userId, role: "STAFF" }),
        ).rejects.toBeInstanceOf(ForbiddenError);
        await changeMemberRole(ownerA, A, { userId: accA.userId, role: "STAFF" });
        const log = await owner.auditLog.findFirstOrThrow({
          where: { orgId: A, action: "membership.role_changed" },
        });
        expect(log.before).toEqual({ role: "ACCOUNTANT" });
        expect(log.after).toEqual({ role: "STAFF" });
        await changeMemberRole(ownerA, A, { userId: accA.userId, role: "ACCOUNTANT" });
        await expect(
          changeMemberRole(ownerA, A, { userId: ownerA.userId, role: "STAFF" }),
        ).rejects.toThrow();
        expect(
          (await listMembers(ownerA, A))
            .filter((m) => m.email !== "admin@x.in")
            .map((m) => m.role)
            .sort(),
        ).toEqual(["ACCOUNTANT", "OWNER", "STAFF"]);
      });
      it("invoice edits are audited and tenant-bound", async () => {
        const r = await updateInvoiceNotes(staffA, A, ids.invA, "updated");
        expect(r!.version).toBe(2);
        expect(
          await owner.auditLog.count({
            where: { orgId: A, action: "invoice.updated", entityId: ids.invA },
          }),
        ).toBe(1);
      });
      it("admin persona has no access to business records even with a membership row", async () => {
        expect(admin.membership).toBeUndefined();
        await expect(listInvoices(admin, A)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(getBusinessProfile(admin, A)).rejects.toBeInstanceOf(ForbiddenError);
      });
      it("customer sees only their own invoices; no org-level access", async () => {
        expect((await listMyInvoices(cust)).map((i) => i.number)).toEqual(["A-1"]);
        await expect(listInvoices(cust, A)).rejects.toBeInstanceOf(ForbiddenError);
      });
      it("auditor: only authorized org, scope and period; read-only; access is logged", async () => {
        const rows = await listInvoices(auditor, A);
        expect(rows.map((r) => r.number)).toEqual(["A-1"]); // A-OLD is outside the period
        await expect(listInvoices(auditor, A, "PURCHASE")).rejects.toBeInstanceOf(ForbiddenError); // not in scope
        await expect(listInvoices(auditor, B)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(updateInvoiceNotes(auditor, A, ids.invA, "x")).rejects.toBeInstanceOf(
          ForbiddenError,
        );
        await expect(getBusinessProfile(auditor, A)).rejects.toBeInstanceOf(ForbiddenError);
        expect(
          await owner.auditLog.count({ where: { orgId: A, action: "audit.invoices_viewed" } }),
        ).toBe(1);
      });
    });

    describe("Better Auth", () => {
      it("registers, signs in, rejects bad passwords, and ignores client-supplied persona", async () => {
        const body = { name: "New User", email: "new@x.in", password: "Str0ngPassw0rd!" };
        await auth.api.signUpEmail({ body: { ...body, persona: "ADMIN" } as never });
        const u = await owner.user.findUniqueOrThrow({ where: { email: body.email } });
        expect(u.persona).toBe("CUSTOMER");
        const acct = await owner.account.findFirstOrThrow({ where: { userId: u.id } });
        expect(acct.password).toBeTruthy();
        expect(acct.password).not.toContain(body.password);
        const ok = await auth.api.signInEmail({
          body: { email: body.email, password: body.password },
        });
        expect(ok.token).toBeTruthy();
        await expect(
          auth.api.signInEmail({ body: { email: body.email, password: "wrong-password-1A" } }),
        ).rejects.toThrow();
        expect(await owner.session.count({ where: { userId: u.id } })).toBe(2); // auto sign-in on register + explicit sign-in
      });
    });
  },
);
