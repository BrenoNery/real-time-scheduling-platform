import { z } from "zod";

const serviceNameSchema = z.string().trim().min(1);

/** Whole minutes, up to one day. */
const durationMinutesSchema = z.number().int().positive().max(1440);

/** The owner is the authenticated provider, so a `providerId` in the body is rejected. */
export const createServiceBodySchema = z
  .object({
    name: serviceNameSchema,
    description: z.string().default(""),
    durationMinutes: durationMinutesSchema,
  })
  .strict();

export type CreateServiceBody = z.infer<typeof createServiceBodySchema>;

/** Omitted fields keep their value, so `description` has no default here. */
export const updateServiceBodySchema = z
  .object({
    name: serviceNameSchema.optional(),
    description: z.string().optional(),
    durationMinutes: durationMinutesSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Expected at least one field to update.");

export type UpdateServiceBody = z.infer<typeof updateServiceBodySchema>;

export const serviceIdParamsSchema = z.object({
  id: z.string().uuid(),
});

export type ServiceIdParams = z.infer<typeof serviceIdParamsSchema>;
