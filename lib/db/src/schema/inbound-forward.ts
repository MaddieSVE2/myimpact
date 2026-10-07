import { pgTable, text, timestamp, primaryKey } from "drizzle-orm/pg-core";

// Retired feature: keep its historical schema so schema synchronization does
// not delete existing forwarding logs. No application code uses this table.
export const inboundForwardsTable = pgTable("inbound_forwards", {
  emailId: text("email_id").notNull(),
  destination: text("destination").notNull(),
  status: text("status").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  outgoingId: text("outgoing_id"),
}, (t) => ({
  pk: primaryKey({ columns: [t.emailId, t.destination] }),
}));