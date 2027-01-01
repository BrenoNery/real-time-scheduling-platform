import type { FastifyInstance } from "fastify";
import { Role } from "@repo/database";
import {
  ErrorCode,
  apiError,
  createServiceBodySchema,
  isNotFoundError,
  serviceIdParamsSchema,
  updateServiceBodySchema,
} from "@repo/shared";
import { requireRole } from "../plugins/jwt.js";
import { ServiceService } from "../services/service.service.js";

export function registerServiceRoutes(app: FastifyInstance): void {
  const serviceService = new ServiceService(app.prisma);
  const providerOnly = { preHandler: requireRole(Role.PROVIDER) };

  app.get("/services", providerOnly, async (request, reply) => {
    const services = await serviceService.listServices(request.user.sub);
    return reply.status(200).send(services);
  });

  app.post("/services", providerOnly, async (request, reply) => {
    const parsed = createServiceBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(422).send(
        apiError(ErrorCode.VALIDATION_ERROR, "Invalid service creation body.", {
          issues: parsed.error.issues,
        }),
      );
    }

    const service = await serviceService.createService(parsed.data, request.user.sub);
    return reply.status(201).send(service);
  });

  app.patch("/services/:id", providerOnly, async (request, reply) => {
    const parsedParams = serviceIdParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      return reply.status(422).send(
        apiError(ErrorCode.VALIDATION_ERROR, "Invalid service id.", {
          issues: parsedParams.error.issues,
        }),
      );
    }

    const parsedBody = updateServiceBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.status(422).send(
        apiError(ErrorCode.VALIDATION_ERROR, "Invalid service update body.", {
          issues: parsedBody.error.issues,
        }),
      );
    }

    try {
      const service = await serviceService.updateService(
        parsedParams.data.id,
        parsedBody.data,
        request.user.sub,
      );
      return reply.status(200).send(service);
    } catch (err) {
      if (isNotFoundError(err)) {
        return reply.status(404).send(
          apiError(ErrorCode.NOT_FOUND, err.message, {
            resource: err.resource,
            id: err.resourceId,
          }),
        );
      }

      throw err;
    }
  });
}
