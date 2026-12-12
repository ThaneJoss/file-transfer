import { relations } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const user = sqliteTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
    image: text("image"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (table) => [uniqueIndex("user_email_unique").on(table.email)],
);

export const usageEvent = sqliteTable(
  "usage_event",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    service: text("service", { enum: ["direct", "stun", "turn", "r2", "sfu", "durable"] }).notNull(),
    action: text("action").notNull(),
    quantity: integer("quantity").notNull().default(0),
    unit: text("unit", { enum: ["bytes", "requests"] }).notNull().default("bytes"),
    idempotencyKey: text("idempotency_key"),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    index("usage_event_user_created_at_idx").on(table.userId, table.createdAt),
    index("usage_event_service_created_at_idx").on(table.service, table.createdAt),
    uniqueIndex("usage_event_idempotency_key_unique").on(table.idempotencyKey),
  ],
);

export const userQuota = sqliteTable(
  "user_quota",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    service: text("service", { enum: ["direct", "stun", "turn", "r2", "sfu", "durable"] }).notNull(),
    unit: text("unit", { enum: ["bytes", "requests"] }).notNull(),
    limitValue: integer("limit_value").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.service, table.unit] }),
    index("user_quota_service_unit_idx").on(table.service, table.unit),
  ],
);

export const userRelations = relations(user, ({ many }) => ({
  usageEvents: many(usageEvent),
  quotas: many(userQuota),
}));

export const usageEventRelations = relations(usageEvent, ({ one }) => ({
  user: one(user, {
    fields: [usageEvent.userId],
    references: [user.id],
  }),
}));

export const userQuotaRelations = relations(userQuota, ({ one }) => ({
  user: one(user, {
    fields: [userQuota.userId],
    references: [user.id],
  }),
}));
