import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import { Role, prisma } from "@repo/database";
import { ErrorCode, NotFoundError } from "@repo/shared";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { authHeader } from "./auth-header.js";

type ServiceResponse = {
  id: string;
  providerId: string;
  name: string;
  description: string;
  durationMinutes: number;
};

type GenerateResponse = {
  created: Array<{ id: string; startsAt: string; endsAt: string }>;
};

function assertError(
  res: { statusCode: number; json: () => unknown },
  status: number,
  code: string,
) {
  assert.equal(res.statusCode, status);
  assert.equal((res.json() as { error: { code: string } }).error.code, code);
}

describe("Provider services API (BRE-129)", () => {
  let app: FastifyInstance;
  let ownerId: string;
  let otherId: string;
  let clientId: string;
  let serviceId: string;
  let otherServiceId: string;
  let asOwner: { authorization: string };
  let asOther: { authorization: string };
  let asClient: { authorization: string };

  before(async () => {
    const runId = randomUUID();
    app = await buildApp({ logger: false });

    const [owner, other, client] = await Promise.all(
      [Role.PROVIDER, Role.PROVIDER, Role.CLIENT].map((role, i) =>
        prisma.user.create({
          data: { email: `bre129-${i}-${runId}@test.local`, name: `BRE-129 User ${i}`, role },
        }),
      ),
    );
    ownerId = owner!.id;
    otherId = other!.id;
    clientId = client!.id;
    asOwner = authHeader(app, ownerId, Role.PROVIDER);
    asOther = authHeader(app, otherId, Role.PROVIDER);
    asClient = authHeader(app, clientId, Role.CLIENT);

    const [service, otherService] = await Promise.all(
      [ownerId, otherId].map((providerId) =>
        prisma.service.create({
          data: {
            providerId,
            name: `BRE-129 Service ${runId}`,
            description: "Original description",
            durationMinutes: 30,
          },
        }),
      ),
    );
    serviceId = service!.id;
    otherServiceId = otherService!.id;
  });

  after(async () => {
    try {
      const providerIds = [ownerId, otherId].filter(Boolean);
      const slotWhere = { service: { providerId: { in: providerIds } } };
      await prisma.notificationJob.deleteMany({ where: { booking: { slot: slotWhere } } });
      await prisma.booking.deleteMany({ where: { slot: slotWhere } });
      await prisma.timeSlot.deleteMany({ where: slotWhere });
      await prisma.service.deleteMany({ where: { providerId: { in: providerIds } } });
      const userIds = [ownerId, otherId, clientId].filter(Boolean);
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await app.close();
    }
  });

  const routes = () => [
    { method: "GET" as const, url: "/services" },
    {
      method: "POST" as const,
      url: "/services",
      payload: { name: "Denied", durationMinutes: 30 },
    },
    { method: "PATCH" as const, url: `/services/${serviceId}`, payload: { name: "Denied" } },
  ];

  const create = (payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/services", headers: asOwner, payload });

  const patch = (id: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: `/services/${id}`, headers: asOwner, payload });

  const stored = (id: string) => prisma.service.findUniqueOrThrow({ where: { id } });

  const ownedCount = () => prisma.service.count({ where: { providerId: ownerId } });

  it("returns 401 without a token and 403 for a client on every route", async () => {
    const before = await stored(serviceId);
    const count = await ownedCount();

    for (const route of routes()) {
      assertError(await app.inject(route), 401, ErrorCode.UNAUTHORIZED);
      assertError(await app.inject({ ...route, headers: asClient }), 403, ErrorCode.FORBIDDEN);
    }

    assert.deepEqual(await stored(serviceId), before);
    assert.equal(await ownedCount(), count);
  });

  it("lists only the services of the token's provider", async () => {
    const res = await app.inject({ method: "GET", url: "/services", headers: asOther });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(
      (res.json() as ServiceResponse[]).map((service) => service.id),
      [otherServiceId],
    );
  });

  it("creates a service owned by the token subject, with an empty default description", async () => {
    const res = await create({ name: "  Massage  ", durationMinutes: 45 });
    assert.equal(res.statusCode, 201);

    const service = res.json() as ServiceResponse;
    assert.equal(service.providerId, ownerId);
    assert.equal(service.name, "Massage");
    assert.equal(service.description, "");
    assert.equal(service.durationMinutes, 45);
    assert.equal((await stored(service.id)).description, "");
  });

  it("rejects a providerId in the create and edit bodies", async () => {
    const before = await stored(serviceId);
    const count = await ownedCount();

    assertError(
      await create({ name: "Stolen", durationMinutes: 30, providerId: otherId }),
      422,
      ErrorCode.VALIDATION_ERROR,
    );
    assertError(
      await patch(serviceId, { name: "Moved", providerId: otherId }),
      422,
      ErrorCode.VALIDATION_ERROR,
    );

    assert.deepEqual(await stored(serviceId), before);
    assert.equal(await ownedCount(), count);
  });

  it("validates the name and the duration on create and edit", async () => {
    const before = await stored(serviceId);
    const count = await ownedCount();
    const invalid = [
      { name: "   " },
      { durationMinutes: 0 },
      { durationMinutes: 1441 },
      { durationMinutes: 30.5 },
    ];

    for (const fields of invalid) {
      assertError(
        await create({ name: "Invalid", durationMinutes: 30, ...fields }),
        422,
        ErrorCode.VALIDATION_ERROR,
      );
      assertError(await patch(serviceId, fields), 422, ErrorCode.VALIDATION_ERROR);
    }

    assert.deepEqual(await stored(serviceId), before);
    assert.equal(await ownedCount(), count);

    const fullDay = await create({ name: "Full day", durationMinutes: 1440 });
    assert.equal(fullDay.statusCode, 201);
    const { id } = fullDay.json() as ServiceResponse;
    assert.equal((await patch(id, { durationMinutes: 1440 })).statusCode, 200);
  });

  it("edits only the fields sent and rejects an empty edit", async () => {
    const before = await stored(serviceId);

    assertError(await patch(serviceId, {}), 422, ErrorCode.VALIDATION_ERROR);
    assert.deepEqual(await stored(serviceId), before);

    const res = await patch(serviceId, { name: "  Renamed  " });
    assert.equal(res.statusCode, 200);
    assert.equal((res.json() as ServiceResponse).description, before.description);
    assert.deepEqual(await stored(serviceId), { ...before, name: "Renamed" });

    assert.equal((await patch(serviceId, { description: "New description" })).statusCode, 200);
    assert.deepEqual(await stored(serviceId), {
      ...before,
      name: "Renamed",
      description: "New description",
    });
  });

  it("answers another provider's service exactly like a missing one", async () => {
    const before = await stored(otherServiceId);

    for (const id of [otherServiceId, randomUUID()]) {
      const res = await patch(id, { name: "Hijacked" });
      assert.equal(res.statusCode, 404);
      assert.deepEqual(res.json(), {
        error: {
          code: ErrorCode.NOT_FOUND,
          message: new NotFoundError("Service", id).message,
          details: { resource: "Service", id },
        },
      });
    }

    assert.deepEqual(await stored(otherServiceId), before);
  });

  it("returns 422 for a non-UUID id", async () => {
    assertError(await patch("not-a-uuid", { name: "Any" }), 422, ErrorCode.VALIDATION_ERROR);
  });

  it("applies a new duration only to slots generated afterwards", async () => {
    const created = await create({ name: "Resizable", durationMinutes: 30 });
    assert.equal(created.statusCode, 201);
    const { id } = created.json() as ServiceResponse;

    const generate = async (date: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/slots/generate",
        headers: asOwner,
        payload: {
          serviceId: id,
          startDate: date,
          endDate: date,
          windowStart: "09:00",
          windowEnd: "11:00",
        },
      });
      assert.equal(res.statusCode, 201);
      return (res.json() as GenerateResponse).created;
    };

    const oldSlots = await generate("2034-01-02");
    assert.equal(oldSlots.length, 4);

    const booked = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: asClient,
      payload: { slotId: oldSlots[0]!.id },
    });
    assert.equal(booked.statusCode, 201);

    const snapshot = () =>
      prisma.timeSlot.findMany({
        where: { id: { in: oldSlots.map((slot) => slot.id) } },
        include: { bookings: true },
        orderBy: { startsAt: "asc" },
      });
    const before = await snapshot();

    assert.equal((await patch(id, { durationMinutes: 60 })).statusCode, 200);
    assert.deepEqual(await snapshot(), before);

    const newSlots = await generate("2034-01-03");
    assert.deepEqual(
      newSlots.map((slot) => [slot.startsAt, slot.endsAt]),
      [
        ["2034-01-03T09:00:00.000Z", "2034-01-03T10:00:00.000Z"],
        ["2034-01-03T10:00:00.000Z", "2034-01-03T11:00:00.000Z"],
      ],
    );
  });
});
