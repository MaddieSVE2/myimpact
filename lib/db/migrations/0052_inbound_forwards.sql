CREATE TABLE IF NOT EXISTS "inbound_forwards" (
  "email_id" text NOT NULL,
  "destination" text NOT NULL,
  "status" text NOT NULL,
  "started_at" timestamptz NOT NULL DEFAULT now(),
  "sent_at" timestamptz,
  "outgoing_id" text,
  CONSTRAINT "inbound_forwards_email_destination_pk" PRIMARY KEY ("email_id", "destination")
);