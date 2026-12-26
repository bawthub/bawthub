-- TASK-4023: drop the two task-search vector indexes. Search orders by the lower
-- of two distances, which neither index can serve, so no query ever used them.
-- The embedding columns and their data stay.

-- DropIndex
DROP INDEX IF EXISTS "AgentTask_embedding_hnsw";

-- DropIndex
DROP INDEX IF EXISTS "AgentTask_responseEmbedding_hnsw";
