-- TASK-4005: the iPhone app's devices join the push subscriptions, with the
-- app's bundle ID and the address the app opened this server at. Additive only:
-- two nullable columns; no row is rewritten.
ALTER TABLE "WebPushSubscription" ADD COLUMN "apnsTopic" TEXT;
ALTER TABLE "WebPushSubscription" ADD COLUMN "appServer" TEXT;
