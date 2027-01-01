import Fastify from "fastify";
import { registerCorsPlugin } from "./plugins/cors.js";
import { registerJwtPlugin } from "./plugins/jwt.js";
import { registerPrismaPlugin } from "./plugins/prisma.js";
import { registerRateLimitPlugin } from "./plugins/rate-limit.js";
import { closeNotificationQueue } from "./queues/notification.queue.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerBookingRoutes } from "./routes/bookings.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerServiceRoutes } from "./routes/services.js";
import { registerSlotRoutes } from "./routes/slots.js";

export async function buildApp(options?: { logger?: boolean }) {
  const app = Fastify({
    logger: options?.logger ?? true,
  });

  await registerCorsPlugin(app);
  await registerJwtPlugin(app);
  await registerPrismaPlugin(app);
  await registerRateLimitPlugin(app);
  registerHealthRoutes(app);
  registerAuthRoutes(app);
  registerBookingRoutes(app);
  registerSlotRoutes(app);
  registerServiceRoutes(app);

  app.addHook("onClose", async () => {
    await closeNotificationQueue();
  });

  return app;
}
