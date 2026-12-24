"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import { api, ApiError } from "@/lib/api";

import { Logo } from "./Logo";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const requested = useSearchParams().get("next") ?? "";
  // Only same-site paths, so the login page can't be used as an open redirect.
  const next = requested.startsWith("/") && !requested.startsWith("//") ? requested : "/meetings";
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isLogin = mode === "login";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const user = isLogin
        ? await api.login(email, password)
        : await api.register(email, password, fullName || email.split("@")[0]);
      queryClient.setQueryData(["me"], user);
      router.replace(next);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  const input =
    "w-full rounded-lg border border-ink-700 bg-ink-900 px-3 py-2.5 text-sm outline-none " +
    "placeholder:text-ink-500 focus:border-accent";

  return (
    <main className="grid min-h-full place-items-center px-4">
      <div className="w-full max-w-sm">
        <Logo className="mb-8 text-lg" />
        <h1 className="text-2xl font-semibold">{isLogin ? "Welcome back" : "Create your account"}</h1>
        <p className="mt-1 text-sm text-ink-300">
          {isLogin ? "Sign in to start or join a meeting." : "Meetings that take their own notes."}
        </p>

        <form onSubmit={submit} className="mt-8 space-y-3">
          {!isLogin && (
            <input
              className={input}
              placeholder="Your name (shown in meetings)"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          )}
          <input
            className={input}
            type="email"
            placeholder="Email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            className={input}
            type="password"
            placeholder="Password"
            autoComplete={isLogin ? "current-password" : "new-password"}
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {error && <p className="text-sm text-red-400">{error}</p>}
          <button
            disabled={busy}
            className="w-full rounded-lg bg-accent-strong px-3 py-2.5 text-sm font-medium text-white transition hover:bg-accent disabled:opacity-60"
          >
            {busy ? "Please wait…" : isLogin ? "Sign in" : "Create account"}
          </button>
        </form>

        <p className="mt-6 text-sm text-ink-300">
          {isLogin ? "No account yet? " : "Already have an account? "}
          <Link href={isLogin ? "/register" : "/login"} className="text-accent hover:underline">
            {isLogin ? "Create one" : "Sign in"}
          </Link>
        </p>
      </div>
    </main>
  );
}
