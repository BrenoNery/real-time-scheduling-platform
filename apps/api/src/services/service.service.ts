import type { PrismaClient, Service } from "@repo/database";
import { NotFoundError, type CreateServiceBody, type UpdateServiceBody } from "@repo/shared";

export class ServiceService {
  constructor(private readonly prisma: PrismaClient) {}

  async listServices(providerId: string): Promise<Service[]> {
    return this.prisma.service.findMany({
      where: { providerId },
      orderBy: { createdAt: "asc" },
    });
  }

  async createService(body: CreateServiceBody, providerId: string): Promise<Service> {
    return this.prisma.service.create({ data: { ...body, providerId } });
  }

  /**
   * The owner filter is part of the write, so another provider's service is never
   * touched and looks the same as a missing one.
   */
  async updateService(id: string, body: UpdateServiceBody, providerId: string): Promise<Service> {
    const [service] = await this.prisma.service.updateManyAndReturn({
      where: { id, providerId },
      data: body,
    });
    if (!service) {
      throw new NotFoundError("Service", id);
    }

    return service;
  }
}
