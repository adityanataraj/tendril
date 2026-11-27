"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Logo } from "@/components/logo";
import { Button, ErrorBox, Field, Input } from "@/components/ui";
import { trpc } from "@/lib/trpc";

const SSO_ERRORS: Record<string, string> = {
  sso_expired: "The sign-in took too long. Please try again.",
  sso_denied: "Your account isn't allowed to sign in. Ask an admin to invite you.",
  sso_failed: "Single sign-on failed. Please try again or contact your admin.",
};

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const utils = trpc.useUtils();
  const config = trpc.auth.config.useQuery();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const login = trpc.auth.login.useMutation({
    onSuccess: (user) => {
      // Prime the session cache so the app shell doesn't bounce back here.
      utils.auth.me.setData(undefined, user);
      const next = params.get("next");
      router.replace(next && next.startsWith("/") && !next.startsWith("//") ? next : "/");
    },
  });
  const ssoError = params.get("error");

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex justify-center">
          <Logo className="text-xl" />
        </div>
        <div className="rounded-xl border border-line bg-white p-6 shadow-sm">
          <h1 className="text-base font-semibold">Sign in</h1>
          <p className="mb-5 mt-0.5 text-sm text-muted">Welcome back. Your customers missed you.</p>
          {ssoError && <ErrorBox error={{ message: SSO_ERRORS[ssoError] ?? "Sign-in failed." }} />}
          {config.data?.sso && (
            <a
              href={config.data.sso.loginUrl}
              className="mt-3 flex h-9 w-full items-center justify-center rounded-lg border border-line text-sm font-medium hover:bg-canvas"
            >
              Continue with single sign-on
            </a>
          )}
          {config.data?.passwordLogin !== false && (
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                login.mutate({ email, password });
              }}
            >
              {config.data?.sso && <div className="text-center text-xs text-muted">or use your password</div>}
              <Field label="Email">
                <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
              </Field>
              <Field label="Password">
                <Input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              <ErrorBox error={login.error} />
              <Button type="submit" className="w-full" loading={login.isPending}>
                Sign in
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
