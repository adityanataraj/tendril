function bool(v: string | undefined, fallback = false) {
  if (v === undefined || v === "") return fallback;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

export const env = {
  get nodeEnv() {
    return process.env.NODE_ENV ?? "development";
  },
  get port() {
    return Number(process.env.PORT ?? 4000);
  },
  get host() {
    return process.env.HOST ?? "0.0.0.0";
  },
  get databaseUrl() {
    return process.env.DATABASE_URL ?? "postgres://tendril:tendril@localhost:5432/tendril";
  },
  get redisUrl() {
    return process.env.REDIS_URL ?? "redis://localhost:6379";
  },
  get appUrl() {
    return (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  },
  get secretKey() {
    const k = process.env.SECRET_KEY;
    if (!k || k.length < 16) {
      if (this.nodeEnv === "production") throw new Error("SECRET_KEY must be set (16+ characters) in production");
      return "dev-only-insecure-secret-key";
    }
    return k;
  },
  get queueMode(): "bullmq" | "inline" {
    return process.env.QUEUE_MODE === "inline" ? "inline" : "bullmq";
  },
  get adminEmail() {
    return process.env.ADMIN_EMAIL;
  },
  get adminPassword() {
    return process.env.ADMIN_PASSWORD;
  },
  get oidc() {
    const issuer = process.env.OIDC_ISSUER;
    const clientId = process.env.OIDC_CLIENT_ID;
    if (!issuer || !clientId) return null;
    const role = process.env.OIDC_DEFAULT_ROLE;
    return {
      issuer,
      clientId,
      clientSecret: process.env.OIDC_CLIENT_SECRET,
      defaultRole: (role === "admin" || role === "viewer" ? role : "csm") as "admin" | "csm" | "viewer",
      only: bool(process.env.OIDC_ONLY),
    };
  },
  get allowPrivateWebhooks() {
    return bool(process.env.ALLOW_PRIVATE_WEBHOOKS);
  },
  get secureCookies() {
    return this.appUrl.startsWith("https://");
  },
};
