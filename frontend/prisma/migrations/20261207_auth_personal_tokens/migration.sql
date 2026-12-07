-- CreateTable
CREATE TABLE "AuthPersonalToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AuthPersonalToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AuthPersonalToken_tokenHash_key" ON "AuthPersonalToken"("tokenHash");

-- CreateIndex
CREATE INDEX "AuthPersonalToken_userId_idx" ON "AuthPersonalToken"("userId");

-- AddForeignKey
ALTER TABLE "AuthPersonalToken" ADD CONSTRAINT "AuthPersonalToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "AuthUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
