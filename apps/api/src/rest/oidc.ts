import type { FastifyInstance } from "fastify";
import * as client from "openid-client";
import { env } from "../env";
import { audit } from "../lib/audit";
import { createSession, SESSION_COOKIE, userForOidc } from "../services/auth";

const FLOW_COOKIE = "tendril_oidc";
let configPromise: Promise<client.Configuration> | null = null;

function oidcConfig() {
  const o = env.oidc!;
  configPromise ??= client.discovery(new URL(o.issuer), o.clientId, o.clientSecret).catch((err) => {
    configPromise = null;
    throw err;
  });
  return configPromise;
}

/** Single sign-on with any OpenID Connect provider (Okta, Google Workspace, Entra ID, Keycloak...). */
export async function oidcRoutes(app: FastifyInstance) {
  const redirectUri = `${env.appUrl}/auth/oidc/callback`;

  app.get("/auth/oidc/login", async (_req, reply) => {
    if (!env.oidc) return reply.code(404).send({ error: "SSO is not configured" });
    const config = await oidcConfig();
    const verifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const url = client.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      scope: "openid email profile",
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      state,
    });
    reply.setCookie(FLOW_COOKIE, JSON.stringify({ verifier, state }), {
      httpOnly: true,
      sameSite: "lax",
      secure: env.secureCookies,
      path: "/auth/oidc",
      maxAge: 600,
      signed: true,
    });
    return reply.redirect(url.href);
  });

  app.get("/auth/oidc/callback", async (req, reply) => {
    if (!env.oidc) return reply.code(404).send({ error: "SSO is not configured" });
    const raw = req.cookies[FLOW_COOKIE];
    const unsigned = raw ? req.unsignCookie(raw) : null;
    if (!unsigned?.valid || !unsigned.value) return reply.redirect(`${env.appUrl}/login?error=sso_expired`);
    const { verifier, state } = JSON.parse(unsigned.value) as { verifier: string; state: string };
    reply.clearCookie(FLOW_COOKIE, { path: "/auth/oidc" });
    try {
      const config = await oidcConfig();
      const currentUrl = new URL(req.url, env.appUrl);
      const tokens = await client.authorizationCodeGrant(config, currentUrl, {
        pkceCodeVerifier: verifier,
        expectedState: state,
      });
      const claims = tokens.claims();
      if (!claims) throw new Error("No ID token returned");
      const user = await userForOidc({
        sub: claims.sub,
        email: typeof claims.email === "string" ? claims.email : undefined,
        name: typeof claims.name === "string" ? claims.name : undefined,
      });
      if (!user) return reply.redirect(`${env.appUrl}/login?error=sso_denied`);
      const session = await createSession(user.id);
      reply.setCookie(SESSION_COOKIE, session.token, {
        httpOnly: true,
        sameSite: "lax",
        secure: env.secureCookies,
        path: "/",
        expires: session.expiresAt,
      });
      await audit({ userId: user.id, label: `user:${user.email}` }, "auth.login_sso", "user", user.id);
      return reply.redirect(`${env.appUrl}/`);
    } catch (err) {
      req.log.error(err, "OIDC callback failed");
      return reply.redirect(`${env.appUrl}/login?error=sso_failed`);
    }
  });
}
