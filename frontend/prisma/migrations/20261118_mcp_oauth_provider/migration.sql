-- CreateTable
CREATE TABLE "AuthOAuthClient" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientSecret" TEXT,
    "clientDiscoveryId" TEXT,
    "disabled" BOOLEAN DEFAULT false,
    "skipConsent" BOOLEAN,
    "enableEndSession" BOOLEAN,
    "subjectType" TEXT,
    "scopes" TEXT[],
    "clientCredentialsScopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "name" TEXT,
    "uri" TEXT,
    "icon" TEXT,
    "contacts" TEXT[],
    "tos" TEXT,
    "policy" TEXT,
    "softwareId" TEXT,
    "softwareVersion" TEXT,
    "softwareStatement" TEXT,
    "redirectUris" TEXT[],
    "postLogoutRedirectUris" TEXT[],
    "backchannelLogoutUri" TEXT,
    "backchannelLogoutSessionRequired" BOOLEAN,
    "tokenEndpointAuthMethod" TEXT,
    "applicationType" TEXT,
    "jwks" TEXT,
    "jwksUri" TEXT,
    "grantTypes" TEXT[],
    "responseTypes" TEXT[],
    "requirePKCE" BOOLEAN,
    "dpopBoundAccessTokens" BOOLEAN DEFAULT false,
    "referenceId" TEXT,
    "metadata" JSONB,

    CONSTRAINT "AuthOAuthClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthOAuthResource" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accessTokenTtl" INTEGER,
    "refreshTokenTtl" INTEGER,
    "signingAlgorithm" TEXT,
    "signingKeyId" TEXT,
    "allowedScopes" TEXT[],
    "customClaims" JSONB,
    "dpopBoundAccessTokensRequired" BOOLEAN DEFAULT false,
    "disabled" BOOLEAN DEFAULT false,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "policyVersion" INTEGER DEFAULT 1,
    "metadata" JSONB,

    CONSTRAINT "AuthOAuthResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthOAuthClientResource" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthOAuthClientResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthOAuthRefreshToken" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "sessionId" TEXT,
    "userId" TEXT NOT NULL,
    "referenceId" TEXT,
    "authorizationCodeId" TEXT,
    "resources" TEXT[],
    "requestedUserInfoClaims" TEXT[],
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "revoked" TIMESTAMP(3),
    "rotatedAt" TIMESTAMP(3),
    "rotationReplayResponse" TEXT,
    "rotationReplayExpiresAt" TIMESTAMP(3),
    "authTime" TIMESTAMP(3),
    "confirmation" JSONB,
    "scopes" TEXT[],

    CONSTRAINT "AuthOAuthRefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthOAuthAccessToken" (
    "id" TEXT NOT NULL,
    "token" TEXT,
    "clientId" TEXT NOT NULL,
    "sessionId" TEXT,
    "userId" TEXT,
    "referenceId" TEXT,
    "authorizationCodeId" TEXT,
    "resources" TEXT[],
    "requestedUserInfoClaims" TEXT[],
    "refreshId" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "revoked" TIMESTAMP(3),
    "confirmation" JSONB,
    "scopes" TEXT[],

    CONSTRAINT "AuthOAuthAccessToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthOAuthConsent" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT,
    "referenceId" TEXT,
    "resources" TEXT[],
    "requestedUserInfoClaims" TEXT[],
    "scopes" TEXT[],
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthOAuthConsent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthOAuthClientAssertion" (
    "id" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthOAuthClientAssertion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AuthOAuthClient_clientId_key" ON "AuthOAuthClient"("clientId");

-- CreateIndex
CREATE INDEX "AuthOAuthClient_userId_idx" ON "AuthOAuthClient"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthOAuthResource_identifier_key" ON "AuthOAuthResource"("identifier");

-- CreateIndex
CREATE INDEX "AuthOAuthClientResource_clientId_idx" ON "AuthOAuthClientResource"("clientId");

-- CreateIndex
CREATE INDEX "AuthOAuthClientResource_resourceId_idx" ON "AuthOAuthClientResource"("resourceId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthOAuthRefreshToken_token_key" ON "AuthOAuthRefreshToken"("token");

-- CreateIndex
CREATE INDEX "AuthOAuthRefreshToken_clientId_idx" ON "AuthOAuthRefreshToken"("clientId");

-- CreateIndex
CREATE INDEX "AuthOAuthRefreshToken_userId_idx" ON "AuthOAuthRefreshToken"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthOAuthAccessToken_token_key" ON "AuthOAuthAccessToken"("token");

-- CreateIndex
CREATE INDEX "AuthOAuthAccessToken_clientId_idx" ON "AuthOAuthAccessToken"("clientId");

-- CreateIndex
CREATE INDEX "AuthOAuthAccessToken_userId_idx" ON "AuthOAuthAccessToken"("userId");

-- CreateIndex
CREATE INDEX "AuthOAuthConsent_clientId_idx" ON "AuthOAuthConsent"("clientId");

-- CreateIndex
CREATE INDEX "AuthOAuthConsent_userId_idx" ON "AuthOAuthConsent"("userId");

-- AddForeignKey
ALTER TABLE "AuthOAuthClient" ADD CONSTRAINT "AuthOAuthClient_userId_fkey" FOREIGN KEY ("userId") REFERENCES "AuthUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthClientResource" ADD CONSTRAINT "AuthOAuthClientResource_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "AuthOAuthClient"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthClientResource" ADD CONSTRAINT "AuthOAuthClientResource_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "AuthOAuthResource"("identifier") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthRefreshToken" ADD CONSTRAINT "AuthOAuthRefreshToken_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "AuthOAuthClient"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthRefreshToken" ADD CONSTRAINT "AuthOAuthRefreshToken_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AuthSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthRefreshToken" ADD CONSTRAINT "AuthOAuthRefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "AuthUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthAccessToken" ADD CONSTRAINT "AuthOAuthAccessToken_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "AuthOAuthClient"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthAccessToken" ADD CONSTRAINT "AuthOAuthAccessToken_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AuthSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthAccessToken" ADD CONSTRAINT "AuthOAuthAccessToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "AuthUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthAccessToken" ADD CONSTRAINT "AuthOAuthAccessToken_refreshId_fkey" FOREIGN KEY ("refreshId") REFERENCES "AuthOAuthRefreshToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthConsent" ADD CONSTRAINT "AuthOAuthConsent_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "AuthOAuthClient"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthOAuthConsent" ADD CONSTRAINT "AuthOAuthConsent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "AuthUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
