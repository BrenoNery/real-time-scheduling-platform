import { Prisma, Role, type PrismaClient } from "@repo/database";
import { NotFoundError, SlotUnavailableError, type ListBookingsQuery } from "@repo/shared";
import {
  enqueueBookingCancellation,
  enqueueBookingConfirmation,
  type BookingConfirmationJobPayload,
} from "../queues/notification.queue.js";
import { LockService } from "./lock.service.js";

const bookingInclude = {
  slot: { include: { service: true } },
  client: { omit: { passwordHash: true } },
} as const;

type BookingWithRelations = Prisma.BookingGetPayload<{
  include: typeof bookingInclude;
}>;

function isPrismaUniqueConstraintError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export class BookingService {
  private readonly lockService: LockService;

  constructor(private readonly prisma: PrismaClient) {
    this.lockService = new LockService();
  }

  /**
   * Atomically book a slot: FOR UPDATE lock → mark BOOKED → insert CONFIRMED booking.
   * After COMMIT, enqueues confirmation (NotificationJob + BullMQ). Enqueue failures
   * never roll back a committed booking.
   */
  async createBooking({
    slotId,
    clientId,
  }: {
    slotId: string;
    clientId: string;
  }): Promise<BookingWithRelations> {
    let booking: BookingWithRelations;
    try {
      booking = await this.prisma.$transaction(async (tx) => {
        await this.lockService.acquireSlotLock(tx, slotId);

        await tx.timeSlot.update({
          where: { id: slotId },
          data: { status: "BOOKED" },
        });

        return tx.booking.create({
          data: {
            slotId,
            clientId,
            status: "CONFIRMED",
          },
          include: bookingInclude,
        });
      });
    } catch (err) {
      if (isPrismaUniqueConstraintError(err)) {
        throw new SlotUnavailableError(slotId);
      }
      throw err;
    }

    await this.enqueueConfirmationSafe(booking);

    return booking;
  }

  async listBookings(
    providerId: string,
    query: ListBookingsQuery = {},
  ): Promise<BookingWithRelations[]> {
    return this.prisma.booking.findMany({
      where: {
        slot: { service: { providerId } },
        ...(query.clientId !== undefined ? { clientId: query.clientId } : {}),
        ...(query.status !== undefined ? { status: query.status } : {}),
      },
      include: bookingInclude,
      orderBy: { bookedAt: "desc" },
    });
  }

  async listClientBookings(clientId: string): Promise<BookingWithRelations[]> {
    return this.prisma.booking.findMany({
      where: { clientId },
      include: bookingInclude,
      orderBy: { bookedAt: "desc" },
    });
  }

  async getBookingById(id: string, providerId: string): Promise<BookingWithRelations> {
    const booking = await this.prisma.booking.findUnique({
      where: { id, slot: { service: { providerId } } },
      include: bookingInclude,
    });

    if (!booking) {
      throw new NotFoundError("Booking", id);
    }

    return booking;
  }

  /**
   * Soft-cancel a booking: lock row → CANCELLED + cancelledAt → free TimeSlot.
   * Already-cancelled bookings return NOT_FOUND (same as missing), as does another
   * provider's or client's booking, whatever its status. Only the booking row is locked.
   */
  async cancelBooking(
    id: string,
    actor: { sub: string; role: Role },
  ): Promise<BookingWithRelations> {
    const ownedByActor =
      actor.role === Role.CLIENT
        ? Prisma.sql`b.client_id = ${actor.sub}::uuid`
        : Prisma.sql`s.provider_id = ${actor.sub}::uuid`;

    const booking = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; status: string; slot_id: string }>>`
        SELECT b.id, b.status, b.slot_id
        FROM bookings b
        JOIN time_slots t ON t.id = b.slot_id
        JOIN services s ON s.id = t.service_id
        WHERE b.id = ${id}::uuid AND ${ownedByActor}
        FOR UPDATE OF b
      `;

      const locked = rows[0];
      if (!locked) {
        throw new NotFoundError("Booking", id);
      }

      if (locked.status === "CANCELLED") {
        throw new NotFoundError("Booking", id, "Booking is already cancelled.");
      }

      const booking = await tx.booking.update({
        where: { id },
        data: {
          status: "CANCELLED",
          cancelledAt: new Date(),
        },
        include: bookingInclude,
      });

      await tx.timeSlot.update({
        where: { id: locked.slot_id },
        data: { status: "AVAILABLE" },
      });

      return booking;
    });

    await this.enqueueCancellationSafe(booking);

    return booking;
  }

  /**
   * Persist PENDING NotificationJob and enqueue BullMQ `booking.confirmation`.
   * Errors are logged and swallowed so the HTTP response stays 201.
   */
  private async enqueueConfirmationSafe(booking: BookingWithRelations): Promise<void> {
    const payload: BookingConfirmationJobPayload = {
      bookingId: booking.id,
      clientEmail: booking.client.email,
      clientName: booking.client.name,
      slotStartsAt: booking.slot.startsAt.toISOString(),
      serviceName: booking.slot.service.name,
    };

    try {
      await this.prisma.notificationJob.create({
        data: {
          bookingId: booking.id,
          type: "CONFIRMATION",
          status: "PENDING",
          payload,
        },
      });
    } catch (err) {
      console.error("[BookingService] Failed to persist NotificationJob after commit", {
        bookingId: booking.id,
        err,
      });
    }

    try {
      await enqueueBookingConfirmation(payload);
    } catch (err) {
      // Redis/BullMQ outages must not fail the booking after COMMIT.
      console.error("[BookingService] Failed to enqueue BullMQ booking.confirmation", {
        bookingId: booking.id,
        err,
      });
    }
  }

  /**
   * Persist PENDING NotificationJob and enqueue BullMQ `booking.cancellation`.
   * Errors are logged and swallowed so the HTTP response stays 200.
   */
  private async enqueueCancellationSafe(booking: BookingWithRelations): Promise<void> {
    const payload: BookingConfirmationJobPayload = {
      bookingId: booking.id,
      clientEmail: booking.client.email,
      clientName: booking.client.name,
      slotStartsAt: booking.slot.startsAt.toISOString(),
      serviceName: booking.slot.service.name,
    };

    try {
      await this.prisma.notificationJob.create({
        data: {
          bookingId: booking.id,
          type: "CANCELLATION",
          status: "PENDING",
          payload,
        },
      });
    } catch (err) {
      console.error("[BookingService] Failed to persist NotificationJob after cancel commit", {
        bookingId: booking.id,
        err,
      });
    }

    try {
      await enqueueBookingCancellation(payload);
    } catch (err) {
      // Redis/BullMQ outages must not fail cancellation after COMMIT.
      console.error("[BookingService] Failed to enqueue BullMQ booking.cancellation", {
        bookingId: booking.id,
        err,
      });
    }
  }
}
