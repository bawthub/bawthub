-- Nullable and additive: legacy in-flight attempts have no claim token and
-- cannot overwrite newer task state after the new runtime is activated.
ALTER TABLE "AgentTask" ADD COLUMN "dispatchClaimId" TEXT;
