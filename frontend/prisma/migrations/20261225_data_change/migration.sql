-- TASK-3984: names of the one-time data changes this install has made (schema-additive).

-- CreateTable
CREATE TABLE "DataChange" (
    "name" TEXT NOT NULL,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DataChange_pkey" PRIMARY KEY ("name")
);
