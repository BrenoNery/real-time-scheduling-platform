import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import {
  BookingStatus,
  NotificationStatus,
  NotificationType,
  Role,
  SlotStatus,
  prisma,
} from "@repo/database";
import { ErrorCode } from "@repo/shared";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { authHeader } from "./auth-header.js";

describe("Booking API CRUD (BRE-41)", () => {
  let app: FastifyInstance;
  let runId: string;
  let providerId: string;
  let asProvider: { authorization: string };
  let serviceId: string;
  let slotId: string;
  let conflictSlotId: string;
  let rebookSlotId: string;
  let startedSlotId: string;
  let upcomingSlotId: string;
  let clientId: string;
  let otherClientId: string;

  before(async () => {
    runId = randomUUID();
    app = await buildApp({ logger: false });

    const provider = await prisma.user.create({
      data: {
        email: `provider-bre41-${runId}@test.local`,
        name: "BRE-41 Provider",
        role: Role.PROVIDER,
      },
    });
    providerId = provider.id;
    asProvider = authHeader(app, providerId, Role.PROVIDER);

    const service = await prisma.service.create({
      data: {
        providerId,
        name: `BRE-41 Service ${runId}`,
        description: "Integration test service for booking CRUD",
        durationMinutes: 30,
      },
    });
    serviceId = service.id;

    const [slot, conflictSlot, rebookSlot] = await Promise.all([
      prisma.timeSlot.create({
        data: {
          serviceId,
          startsAt: new Date(Date.UTC(2031, 0, 1, 10, 0, 0)),
          endsAt: new Date(Date.UTC(2031, 0, 1, 10, 30, 0)),
          status: SlotStatus.AVAILABLE,
        },
      }),
      prisma.timeSlot.create({
        data: {
          serviceId,
          startsAt: new Date(Date.UTC(2031, 0, 1, 11, 0, 0)),
          endsAt: new Date(Date.UTC(2031, 0, 1, 11, 30, 0)),
          status: SlotStatus.AVAILABLE,
        },
      }),
      prisma.timeSlot.create({
        data: {
          serviceId,
          startsAt: new Date(Date.UTC(2031, 0, 1, 12, 0, 0)),
          endsAt: new Date(Date.UTC(2031, 0, 1, 12, 30, 0)),
          status: SlotStatus.AVAILABLE,
        },
      }),
    ]);
    slotId = slot.id;
    conflictSlotId = conflictSlot.id;
    rebookSlotId = rebookSlot.id;

    // Close to now on purpose: a timezone mistake of a few hours would flip both cases.
    const now = Date.now();
    const [startedSlot, upcomingSlot] = await Promise.all(
      [now - 5 * 60_000, now + 60 * 60_000].map((startsAt) =>
        prisma.timeSlot.create({
          data: {
            serviceId,
            startsAt: new Date(startsAt),
            endsAt: new Date(startsAt + 30 * 60_000),
            status: SlotStatus.AVAILABLE,
          },
        }),
      ),
    );
    startedSlotId = startedSlot!.id;
    upcomingSlotId = upcomingSlot!.id;

    const [client, otherClient] = await Promise.all([
      prisma.user.create({
        data: {
          email: `client-bre41-${runId}@test.local`,
          name: "BRE-41 Client",
          role: Role.CLIENT,
        },
      }),
      prisma.user.create({
        data: {
          email: `client-bre41-other-${runId}@test.local`,
          name: "BRE-41 Other Client",
          role: Role.CLIENT,
        },
      }),
    ]);
    clientId = client.id;
    otherClientId = otherClient.id;
  });

  after(async () => {
    try {
      const slotIds = [slotId, conflictSlotId, rebookSlotId, startedSlotId, upcomingSlotId].filter(
        Boolean,
      );
      if (slotIds.length > 0) {
        const bookings = await prisma.booking.findMany({
          where: { slotId: { in: slotIds } },
          select: { id: true },
        });
        const bookingIds = bookings.map((b) => b.id);
        if (bookingIds.length > 0) {
          await prisma.notificationJob.deleteMany({
            where: { bookingId: { in: bookingIds } },
          });
          await prisma.booking.deleteMany({
            where: { id: { in: bookingIds } },
          });
        }
        await prisma.timeSlot.deleteMany({ where: { id: { in: slotIds } } });
      }
      if (serviceId) {
        await prisma.service.deleteMany({ where: { id: serviceId } });
      }
      const userIds = [providerId, clientId, otherClientId].filter(Boolean);
      if (userIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    } finally {
      await app.close();
    }
  });

  it("happy path: create → get → list → cancel frees slot", async () => {
    const createRes = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: authHeader(app, clientId, Role.CLIENT),
      payload: { slotId },
    });
    assert.equal(createRes.statusCode, 201);
    const created = createRes.json() as {
      id: string;
      status: string;
      slotId: string;
      clientId: string;
    };
    assert.equal(created.status, BookingStatus.CONFIRMED);
    assert.equal(created.slotId, slotId);
    assert.equal(created.clientId, clientId);

    const notificationJobs = await prisma.notificationJob.findMany({
      where: { bookingId: created.id },
    });
    assert.equal(notificationJobs.length, 1);
    assert.equal(notificationJobs[0]!.type, NotificationType.CONFIRMATION);
    assert.equal(notificationJobs[0]!.status, NotificationStatus.PENDING);

    const getRes = await app.inject({
      method: "GET",
      url: `/bookings/${created.id}`,
      headers: asProvider,
    });
    assert.equal(getRes.statusCode, 200);
    const fetched = getRes.json() as {
      id: string;
      slot: { id: string; service: { name: string } };
      client: { id: string };
    };
    assert.equal(fetched.id, created.id);
    assert.equal(fetched.slot.id, slotId);
    assert.equal(fetched.client.id, clientId);
    assert.ok(fetched.slot.service.name.includes("BRE-41 Service"));

    const listRes = await app.inject({
      method: "GET",
      url: `/bookings?clientId=${clientId}`,
      headers: asProvider,
    });
    assert.equal(listRes.statusCode, 200);
    const list = listRes.json() as Array<{ id: string }>;
    assert.ok(list.some((b) => b.id === created.id));

    const cancelRes = await app.inject({
      method: "DELETE",
      url: `/bookings/${created.id}`,
      headers: asProvider,
    });
    assert.equal(cancelRes.statusCode, 200);
    const cancelled = cancelRes.json() as {
      id: string;
      status: string;
      cancelledAt: string | null;
    };
    assert.equal(cancelled.status, BookingStatus.CANCELLED);
    assert.ok(cancelled.cancelledAt);

    const slot = await prisma.timeSlot.findUniqueOrThrow({
      where: { id: slotId },
    });
    assert.equal(slot.status, SlotStatus.AVAILABLE);

    const booking = await prisma.booking.findUniqueOrThrow({
      where: { id: created.id },
    });
    assert.equal(booking.status, BookingStatus.CANCELLED);
    assert.ok(booking.cancelledAt);

    const notificationJobsAfterCancel = await prisma.notificationJob.findMany({
      where: { bookingId: created.id },
    });
    const cancellationJobs = notificationJobsAfterCancel.filter(
      (job) => job.type === NotificationType.CANCELLATION,
    );
    assert.equal(cancellationJobs.length, 1);
    assert.equal(cancellationJobs[0]!.status, NotificationStatus.PENDING);

    // Second cancel → 404 (already cancelled)
    const secondCancel = await app.inject({
      method: "DELETE",
      url: `/bookings/${created.id}`,
      headers: asProvider,
    });
    assert.equal(secondCancel.statusCode, 404);
    const secondBody = secondCancel.json() as {
      error: { code: string; message: string };
    };
    assert.equal(secondBody.error.code, ErrorCode.NOT_FOUND);
    assert.match(secondBody.error.message, /already cancelled/i);
  });

  it("returns 409 SLOT_UNAVAILABLE when booking an already taken slot", async () => {
    const first = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: authHeader(app, clientId, Role.CLIENT),
      payload: { slotId: conflictSlotId },
    });
    assert.equal(first.statusCode, 201);

    const second = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: authHeader(app, otherClientId, Role.CLIENT),
      payload: { slotId: conflictSlotId },
    });
    assert.equal(second.statusCode, 409);
    const body = second.json() as {
      error: { code: string; details?: { slotId?: string } };
    };
    assert.equal(body.error.code, ErrorCode.SLOT_UNAVAILABLE);
    assert.equal(body.error.details?.slotId, conflictSlotId);

    const confirmed = await prisma.booking.findMany({
      where: { slotId: conflictSlotId, status: { not: BookingStatus.CANCELLED } },
    });
    assert.equal(confirmed.length, 1);
    assert.equal(confirmed[0]!.status, BookingStatus.CONFIRMED);
  });

  it("allows a new client to book a slot after soft-cancel (BRE-76)", async () => {
    const first = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: authHeader(app, clientId, Role.CLIENT),
      payload: { slotId: rebookSlotId },
    });
    assert.equal(first.statusCode, 201);
    const original = first.json() as { id: string };

    const cancelRes = await app.inject({
      method: "DELETE",
      url: `/bookings/${original.id}`,
      headers: asProvider,
    });
    assert.equal(cancelRes.statusCode, 200);

    const rebook = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: authHeader(app, otherClientId, Role.CLIENT),
      payload: { slotId: rebookSlotId },
    });
    assert.equal(rebook.statusCode, 201);
    const rebooked = rebook.json() as {
      id: string;
      status: string;
      slotId: string;
      clientId: string;
    };
    assert.equal(rebooked.status, BookingStatus.CONFIRMED);
    assert.equal(rebooked.slotId, rebookSlotId);
    assert.equal(rebooked.clientId, otherClientId);
    assert.notEqual(rebooked.id, original.id);

    const slot = await prisma.timeSlot.findUniqueOrThrow({
      where: { id: rebookSlotId },
    });
    assert.equal(slot.status, SlotStatus.BOOKED);

    const rows = await prisma.booking.findMany({
      where: { slotId: rebookSlotId },
      orderBy: { bookedAt: "asc" },
    });
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.id, original.id);
    assert.equal(rows[0]!.status, BookingStatus.CANCELLED);
    assert.ok(rows[0]!.cancelledAt);
    assert.equal(rows[1]!.id, rebooked.id);
    assert.equal(rows[1]!.status, BookingStatus.CONFIRMED);
    assert.equal(rows[1]!.clientId, otherClientId);

    const third = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: authHeader(app, clientId, Role.CLIENT),
      payload: { slotId: rebookSlotId },
    });
    assert.equal(third.statusCode, 409);
    const thirdBody = third.json() as { error: { code: string } };
    assert.equal(thirdBody.error.code, ErrorCode.SLOT_UNAVAILABLE);
  });

  it("returns 409 SLOT_UNAVAILABLE for a slot that has already started (BRE-127)", async () => {
    const before = await prisma.timeSlot.findUniqueOrThrow({ where: { id: startedSlotId } });

    const res = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: authHeader(app, clientId, Role.CLIENT),
      payload: { slotId: startedSlotId },
    });
    assert.equal(res.statusCode, 409);
    const body = res.json() as { error: { code: string; details?: { slotId?: string } } };
    assert.equal(body.error.code, ErrorCode.SLOT_UNAVAILABLE);
    assert.equal(body.error.details?.slotId, startedSlotId);

    assert.equal(await prisma.booking.count({ where: { slotId: startedSlotId } }), 0);
    const slot = await prisma.timeSlot.findUniqueOrThrow({ where: { id: startedSlotId } });
    assert.deepEqual(slot, before);
  });

  it("books a slot that starts soon (BRE-127)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: authHeader(app, clientId, Role.CLIENT),
      payload: { slotId: upcomingSlotId },
    });
    assert.equal(res.statusCode, 201);
  });

  it("returns 404 envelope for unknown booking id on GET and DELETE", async () => {
    const missingId = randomUUID();

    const getRes = await app.inject({
      method: "GET",
      url: `/bookings/${missingId}`,
      headers: asProvider,
    });
    assert.equal(getRes.statusCode, 404);
    const getBody = getRes.json() as { error: { code: string } };
    assert.equal(getBody.error.code, ErrorCode.NOT_FOUND);

    const deleteRes = await app.inject({
      method: "DELETE",
      url: `/bookings/${missingId}`,
      headers: asProvider,
    });
    assert.equal(deleteRes.statusCode, 404);
    const deleteBody = deleteRes.json() as { error: { code: string } };
    assert.equal(deleteBody.error.code, ErrorCode.NOT_FOUND);
  });

  it("returns 422 envelope for invalid body and params", async () => {
    const badBody = await app.inject({
      method: "POST",
      url: "/bookings",
      headers: authHeader(app, clientId, Role.CLIENT),
      payload: { slotId: "not-a-uuid" },
    });
    assert.equal(badBody.statusCode, 422);
    const bodyErr = badBody.json() as { error: { code: string } };
    assert.equal(bodyErr.error.code, ErrorCode.VALIDATION_ERROR);

    const badParam = await app.inject({
      method: "GET",
      url: "/bookings/not-a-uuid",
      headers: asProvider,
    });
    assert.equal(badParam.statusCode, 422);
    const paramErr = badParam.json() as { error: { code: string } };
    assert.equal(paramErr.error.code, ErrorCode.VALIDATION_ERROR);

    const badQuery = await app.inject({
      method: "GET",
      url: "/bookings?clientId=not-a-uuid",
      headers: asProvider,
    });
    assert.equal(badQuery.statusCode, 422);
    const queryErr = badQuery.json() as { error: { code: string } };
    assert.equal(queryErr.error.code, ErrorCode.VALIDATION_ERROR);
  });
});
