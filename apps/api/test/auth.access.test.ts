import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import { BookingStatus, Role, SlotStatus, prisma } from "@repo/database";
import { ErrorCode, NotFoundError } from "@repo/shared";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { authHeader } from "./auth-header.js";

/** The exact body a missing resource gets, so a denied request leaks nothing. */
function assertMissing(
  res: { statusCode: number; json: () => unknown },
  resource: string,
  id: string,
) {
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.json(), {
    error: {
      code: ErrorCode.NOT_FOUND,
      message: new NotFoundError(resource, id).message,
      details: { resource, id },
    },
  });
}

describe("Provider and Client access control (BRE-91)", () => {
  let app: FastifyInstance;
  let runId: string;
  let providerId: string;
  let clientId: string;
  let serviceId: string;
  let slotId: string;
  let asProvider: { authorization: string };
  let asClient: { authorization: string };

  before(async () => {
    runId = randomUUID();
    app = await buildApp({ logger: false });

    const [provider, client] = await Promise.all([
      prisma.user.create({
        data: {
          email: `provider-bre91-${runId}@test.local`,
          name: "BRE-91 Provider",
          role: Role.PROVIDER,
        },
      }),
      prisma.user.create({
        data: {
          email: `client-bre91-${runId}@test.local`,
          name: "BRE-91 Client",
          role: Role.CLIENT,
        },
      }),
    ]);
    providerId = provider.id;
    clientId = client.id;
    asProvider = authHeader(app, providerId, Role.PROVIDER);
    asClient = authHeader(app, clientId, Role.CLIENT);

    const service = await prisma.service.create({
      data: {
        providerId,
        name: `BRE-91 Service ${runId}`,
        description: "Access control test service",
        durationMinutes: 30,
      },
    });
    serviceId = service.id;

    const slot = await prisma.timeSlot.create({
      data: {
        serviceId,
        startsAt: new Date(Date.UTC(2033, 0, 1, 10, 0, 0)),
        endsAt: new Date(Date.UTC(2033, 0, 1, 10, 30, 0)),
        status: SlotStatus.AVAILABLE,
      },
    });
    slotId = slot.id;
  });

  after(async () => {
    try {
      if (slotId) {
        const bookings = await prisma.booking.findMany({ where: { slotId }, select: { id: true } });
        const bookingIds = bookings.map((b) => b.id);
        await prisma.notificationJob.deleteMany({ where: { bookingId: { in: bookingIds } } });
        await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
        await prisma.timeSlot.deleteMany({ where: { id: slotId } });
      }
      if (serviceId) {
        await prisma.service.deleteMany({ where: { id: serviceId } });
      }
      const userIds = [providerId, clientId].filter(Boolean);
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await app.close();
    }
  });

  const providerRoutes = () => [
    {
      method: "POST" as const,
      url: "/slots/generate",
      payload: { serviceId, startDate: "2033-01-02", endDate: "2033-01-02" },
    },
    { method: "PATCH" as const, url: `/slots/${slotId}`, payload: { status: "BLOCKED" } },
    { method: "GET" as const, url: "/bookings" },
    { method: "GET" as const, url: `/bookings/${randomUUID()}` },
    { method: "DELETE" as const, url: `/bookings/${randomUUID()}` },
  ];

  function assertError(
    res: { statusCode: number; json: () => unknown },
    status: number,
    code: string,
  ) {
    assert.equal(res.statusCode, status);
    assert.equal((res.json() as { error: { code: string } }).error.code, code);
  }

  it("protected routes return 401 UNAUTHORIZED without a valid token", async () => {
    const expired = app.jwt.sign({ sub: clientId, role: Role.CLIENT }, { expiresIn: -60 });
    const badHeaders = [
      undefined,
      { authorization: "Bearer not-a-jwt" },
      { authorization: `Bearer ${asClient.authorization.slice(7, -2)}xx` },
      { authorization: `Bearer ${expired}` },
    ];

    for (const route of [
      ...providerRoutes(),
      { method: "POST" as const, url: "/bookings", payload: { slotId } },
      { method: "GET" as const, url: "/me/bookings" },
    ]) {
      for (const headers of badHeaders) {
        const res = await app.inject({ ...route, headers });
        assertError(res, 401, ErrorCode.UNAUTHORIZED);
      }
    }

    const slot = await prisma.timeSlot.findUniqueOrThrow({ where: { id: slotId } });
    assert.equal(slot.status, SlotStatus.AVAILABLE);
  });

  it("a client token gets 403 FORBIDDEN on provider routes", async () => {
    for (const route of providerRoutes()) {
      const res = await app.inject({ ...route, headers: asClient });
      // DELETE also accepts a client (BRE-110); an unknown id is just missing.
      if (route.method === "DELETE") {
        assertError(res, 404, ErrorCode.NOT_FOUND);
      } else {
        assertError(res, 403, ErrorCode.FORBIDDEN);
      }
    }

    const slot = await prisma.timeSlot.findUniqueOrThrow({ where: { id: slotId } });
    assert.equal(slot.status, SlotStatus.AVAILABLE);
  });

  it("a provider token gets 403 FORBIDDEN on POST /bookings", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: asProvider,
      payload: { slotId },
    });
    assertError(res, 403, ErrorCode.FORBIDDEN);
    assert.equal(await prisma.booking.count({ where: { slotId } }), 0);
  });

  it("rejects a clientId in the booking body with 422 VALIDATION_ERROR", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: asClient,
      payload: { slotId, clientId: randomUUID() },
    });
    assertError(res, 422, ErrorCode.VALIDATION_ERROR);
    assert.equal(await prisma.booking.count({ where: { slotId } }), 0);
  });

  it("a client books for itself: the booking client is the token subject", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: asClient,
      payload: { slotId },
    });
    assert.equal(res.statusCode, 201);
    const booking = res.json() as { clientId: string; status: string };
    assert.equal(booking.clientId, clientId);
    assert.equal(booking.status, BookingStatus.CONFIRMED);
    assert.ok(!res.body.includes("passwordHash"), "response carries passwordHash");
  });

  it("public routes stay open without a token", async () => {
    const health = await app.inject({ method: "GET", url: "/health" });
    assert.equal(health.statusCode, 200);

    const slots = await app.inject({ method: "GET", url: `/slots?serviceId=${serviceId}` });
    assert.equal(slots.statusCode, 200);
  });
});

describe("Provider ownership scoping (BRE-109)", () => {
  let app: FastifyInstance;
  let ownerId: string;
  let otherId: string;
  let clientId: string;
  let serviceId: string;
  let confirmedSlotId: string;
  let cancelledSlotId: string;
  let freeSlotId: string;
  let confirmedId: string;
  let cancelledId: string;
  let asOwner: { authorization: string };
  let asOther: { authorization: string };

  before(async () => {
    const runId = randomUUID();
    app = await buildApp({ logger: false });

    const [owner, other, client] = await Promise.all(
      [Role.PROVIDER, Role.PROVIDER, Role.CLIENT].map((role, i) =>
        prisma.user.create({
          data: { email: `bre109-${i}-${runId}@test.local`, name: `BRE-109 User ${i}`, role },
        }),
      ),
    );
    ownerId = owner!.id;
    otherId = other!.id;
    clientId = client!.id;
    asOwner = authHeader(app, ownerId, Role.PROVIDER);
    asOther = authHeader(app, otherId, Role.PROVIDER);

    const service = await prisma.service.create({
      data: {
        providerId: ownerId,
        name: `BRE-109 Service ${runId}`,
        description: "Ownership test service",
        durationMinutes: 30,
      },
    });
    serviceId = service.id;

    const [confirmedSlot, cancelledSlot, freeSlot] = await Promise.all(
      [SlotStatus.BOOKED, SlotStatus.AVAILABLE, SlotStatus.AVAILABLE].map((status, i) =>
        prisma.timeSlot.create({
          data: {
            serviceId,
            startsAt: new Date(Date.UTC(2034, 0, 1, 10 + i)),
            endsAt: new Date(Date.UTC(2034, 0, 1, 10 + i, 30)),
            status,
          },
        }),
      ),
    );
    confirmedSlotId = confirmedSlot!.id;
    cancelledSlotId = cancelledSlot!.id;
    freeSlotId = freeSlot!.id;

    const confirmed = await prisma.booking.create({
      data: { slotId: confirmedSlotId, clientId, status: BookingStatus.CONFIRMED },
    });
    confirmedId = confirmed.id;
    const cancelled = await prisma.booking.create({
      data: {
        slotId: cancelledSlotId,
        clientId,
        status: BookingStatus.CANCELLED,
        cancelledAt: new Date(),
      },
    });
    cancelledId = cancelled.id;
  });

  after(async () => {
    try {
      if (serviceId) {
        const where = { slot: { serviceId } };
        await prisma.notificationJob.deleteMany({ where: { booking: where } });
        await prisma.booking.deleteMany({ where });
        await prisma.timeSlot.deleteMany({ where: { serviceId } });
        await prisma.service.deleteMany({ where: { id: serviceId } });
      }
      const userIds = [ownerId, otherId, clientId].filter(Boolean);
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await app.close();
    }
  });

  async function listedIds(headers: { authorization: string }, query = "") {
    const res = await app.inject({ method: "GET", url: `/bookings${query}`, headers });
    assert.equal(res.statusCode, 200);
    assert.ok(!res.body.includes("passwordHash"), "response carries passwordHash");
    return (res.json() as Array<{ id: string }>).map((booking) => booking.id).sort();
  }

  it("GET /bookings lists only the provider's own bookings, filters included", async () => {
    assert.deepEqual(await listedIds(asOwner), [confirmedId, cancelledId].sort());
    assert.deepEqual(await listedIds(asOwner, "?status=CONFIRMED"), [confirmedId]);
    assert.deepEqual(await listedIds(asOther), []);
    assert.deepEqual(await listedIds(asOther, `?clientId=${clientId}&status=CONFIRMED`), []);
  });

  it("GET /bookings/:id hides another provider's booking", async () => {
    const url = `/bookings/${confirmedId}`;
    const denied = await app.inject({ method: "GET", url, headers: asOther });
    assertMissing(denied, "Booking", confirmedId);

    const own = await app.inject({ method: "GET", url, headers: asOwner });
    assert.equal(own.statusCode, 200);
    assert.ok(!own.body.includes("passwordHash"), "response carries passwordHash");
  });

  it("DELETE /bookings/:id hides another provider's booking and changes nothing", async () => {
    for (const id of [confirmedId, cancelledId]) {
      const denied = await app.inject({
        method: "DELETE",
        url: `/bookings/${id}`,
        headers: asOther,
      });
      assertMissing(denied, "Booking", id);
    }

    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: confirmedId } });
    assert.equal(booking.status, BookingStatus.CONFIRMED);
    assert.equal(booking.cancelledAt, null);
    const slot = await prisma.timeSlot.findUniqueOrThrow({ where: { id: confirmedSlotId } });
    assert.equal(slot.status, SlotStatus.BOOKED);
    assert.equal(await prisma.notificationJob.count({ where: { bookingId: confirmedId } }), 0);

    const own = await app.inject({
      method: "DELETE",
      url: `/bookings/${confirmedId}`,
      headers: asOwner,
    });
    assert.equal(own.statusCode, 200);
    assert.ok(!own.body.includes("passwordHash"), "response carries passwordHash");
  });

  it("PATCH /slots/:id hides another provider's slot, booked or not", async () => {
    const bookedSlot = await prisma.timeSlot.update({
      where: { id: cancelledSlotId },
      data: { status: SlotStatus.BOOKED },
    });

    for (const id of [freeSlotId, bookedSlot.id]) {
      const denied = await app.inject({
        method: "PATCH",
        url: `/slots/${id}`,
        headers: asOther,
        payload: { status: SlotStatus.BLOCKED },
      });
      assertMissing(denied, "Slot", id);
    }

    const free = await prisma.timeSlot.findUniqueOrThrow({ where: { id: freeSlotId } });
    assert.equal(free.status, SlotStatus.AVAILABLE);
    const booked = await prisma.timeSlot.findUniqueOrThrow({ where: { id: bookedSlot.id } });
    assert.equal(booked.status, SlotStatus.BOOKED);

    const own = await app.inject({
      method: "PATCH",
      url: `/slots/${freeSlotId}`,
      headers: asOwner,
      payload: { status: SlotStatus.BLOCKED },
    });
    assert.equal(own.statusCode, 200);
  });

  it("POST /slots/generate hides another provider's service and creates nothing", async () => {
    const payload = { serviceId, startDate: "2034-01-02", endDate: "2034-01-02" };
    const before = await prisma.timeSlot.count({ where: { serviceId } });

    const denied = await app.inject({
      method: "POST",
      url: "/slots/generate",
      headers: asOther,
      payload,
    });
    assertMissing(denied, "Service", serviceId);
    assert.equal(await prisma.timeSlot.count({ where: { serviceId } }), before);

    const own = await app.inject({
      method: "POST",
      url: "/slots/generate",
      headers: asOwner,
      payload,
    });
    assert.equal(own.statusCode, 201);
    assert.ok((await prisma.timeSlot.count({ where: { serviceId } })) > before);
  });
});

describe("Client bookings API (BRE-110)", () => {
  let app: FastifyInstance;
  let providerId: string;
  let clientId: string;
  let otherId: string;
  let serviceId: string;
  let serviceName: string;
  let confirmedSlotId: string;
  let confirmedId: string;
  let cancelledId: string;
  let otherBookingId: string;
  let asProvider: { authorization: string };
  let asClient: { authorization: string };
  let asOther: { authorization: string };

  before(async () => {
    const runId = randomUUID();
    app = await buildApp({ logger: false });

    const [provider, client, other] = await Promise.all(
      [Role.PROVIDER, Role.CLIENT, Role.CLIENT].map((role, i) =>
        prisma.user.create({
          data: {
            email: `bre110-${i}-${runId}@test.local`,
            name: `BRE-110 User ${i}`,
            role,
            passwordHash: "scrypt$not-a-real-hash",
          },
        }),
      ),
    );
    providerId = provider!.id;
    clientId = client!.id;
    otherId = other!.id;
    asProvider = authHeader(app, providerId, Role.PROVIDER);
    asClient = authHeader(app, clientId, Role.CLIENT);
    asOther = authHeader(app, otherId, Role.CLIENT);

    serviceName = `BRE-110 Service ${runId}`;
    const service = await prisma.service.create({
      data: {
        providerId,
        name: serviceName,
        description: "Client bookings test service",
        durationMinutes: 30,
      },
    });
    serviceId = service.id;

    const [confirmedSlot, cancelledSlot, otherSlot] = await Promise.all(
      [SlotStatus.BOOKED, SlotStatus.AVAILABLE, SlotStatus.BOOKED].map((status, i) =>
        prisma.timeSlot.create({
          data: {
            serviceId,
            startsAt: new Date(Date.UTC(2035, 0, 1, 10 + i)),
            endsAt: new Date(Date.UTC(2035, 0, 1, 10 + i, 30)),
            status,
          },
        }),
      ),
    );
    confirmedSlotId = confirmedSlot!.id;

    const [confirmed, cancelled, others] = await Promise.all([
      prisma.booking.create({
        data: {
          slotId: confirmedSlotId,
          clientId,
          status: BookingStatus.CONFIRMED,
          bookedAt: new Date(Date.UTC(2026, 0, 1)),
        },
      }),
      prisma.booking.create({
        data: {
          slotId: cancelledSlot!.id,
          clientId,
          status: BookingStatus.CANCELLED,
          bookedAt: new Date(Date.UTC(2026, 0, 2)),
          cancelledAt: new Date(),
        },
      }),
      prisma.booking.create({
        data: { slotId: otherSlot!.id, clientId: otherId, status: BookingStatus.CONFIRMED },
      }),
    ]);
    confirmedId = confirmed.id;
    cancelledId = cancelled.id;
    otherBookingId = others.id;
  });

  after(async () => {
    try {
      if (serviceId) {
        const where = { slot: { serviceId } };
        await prisma.notificationJob.deleteMany({ where: { booking: where } });
        await prisma.booking.deleteMany({ where });
        await prisma.timeSlot.deleteMany({ where: { serviceId } });
        await prisma.service.deleteMany({ where: { id: serviceId } });
      }
      const userIds = [providerId, clientId, otherId].filter(Boolean);
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await app.close();
    }
  });

  async function myBookings(headers: { authorization: string }) {
    const res = await app.inject({ method: "GET", url: "/me/bookings", headers });
    assert.equal(res.statusCode, 200);
    assert.ok(!res.body.includes("passwordHash"), "response carries passwordHash");
    return res.json() as Array<{
      id: string;
      status: string;
      slot: { startsAt: string; service: { name: string } };
    }>;
  }

  it("GET /me/bookings lists only the client's own bookings, newest first", async () => {
    const own = await myBookings(asClient);
    assert.deepEqual(
      own.map((b) => [b.id, b.status]),
      [
        [cancelledId, BookingStatus.CANCELLED],
        [confirmedId, BookingStatus.CONFIRMED],
      ],
    );
    assert.equal(own[1]!.slot.startsAt, new Date(Date.UTC(2035, 0, 1, 10)).toISOString());
    assert.equal(own[1]!.slot.service.name, serviceName);
    assert.deepEqual(
      (await myBookings(asOther)).map((b) => b.id),
      [otherBookingId],
    );
  });

  it("GET /me/bookings returns 403 to a provider", async () => {
    const res = await app.inject({ method: "GET", url: "/me/bookings", headers: asProvider });
    assert.equal(res.statusCode, 403);
  });

  it("DELETE /bookings/:id hides another client's booking and changes nothing", async () => {
    for (const id of [confirmedId, cancelledId]) {
      const denied = await app.inject({
        method: "DELETE",
        url: `/bookings/${id}`,
        headers: asOther,
      });
      assertMissing(denied, "Booking", id);
    }

    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: confirmedId } });
    assert.equal(booking.status, BookingStatus.CONFIRMED);
    const slot = await prisma.timeSlot.findUniqueOrThrow({ where: { id: confirmedSlotId } });
    assert.equal(slot.status, SlotStatus.BOOKED);
    assert.equal(await prisma.notificationJob.count({ where: { bookingId: confirmedId } }), 0);
  });

  it("DELETE /bookings/:id returns 403 to an admin", async () => {
    const res = await app.inject({
      method: "DELETE",
      url: `/bookings/${confirmedId}`,
      headers: authHeader(app, randomUUID(), Role.ADMIN),
    });
    assert.equal(res.statusCode, 403);
  });

  it("a client cancels its own booking and the slot can be booked again", async () => {
    const url = `/bookings/${confirmedId}`;
    const res = await app.inject({ method: "DELETE", url, headers: asClient });
    assert.equal(res.statusCode, 200);
    assert.ok(!res.body.includes("passwordHash"), "response carries passwordHash");
    assert.equal((res.json() as { status: string }).status, BookingStatus.CANCELLED);
    const slot = await prisma.timeSlot.findUniqueOrThrow({ where: { id: confirmedSlotId } });
    assert.equal(slot.status, SlotStatus.AVAILABLE);
    assert.equal(
      await prisma.notificationJob.count({
        where: { bookingId: confirmedId, type: "CANCELLATION" },
      }),
      1,
    );

    const again = await app.inject({ method: "DELETE", url, headers: asClient });
    assert.equal(again.statusCode, 404);
    assert.equal(
      (again.json() as { error: { message: string } }).error.message,
      "Booking is already cancelled.",
    );

    const rebook = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: asOther,
      payload: { slotId: confirmedSlotId },
    });
    assert.equal(rebook.statusCode, 201);
    assert.ok(!rebook.body.includes("passwordHash"), "response carries passwordHash");
  });
});
