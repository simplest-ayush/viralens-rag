-- Documents attached together with a chat message (shown as cards on the message).
ALTER TABLE "Message" ADD COLUMN "attachments" JSONB;
