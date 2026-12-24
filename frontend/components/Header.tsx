"use client";

import { useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { api } from "@/lib/api";
import type { User } from "@/lib/types";

import { Logo } from "./Logo";

export function Header({ user, children }: { user?: User; children?: React.ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();

  async function logout() {
    await api.logout();
    queryClient.clear();
    router.replace("/login");
  }

  return (
    <header className="flex h-14 shrink-0 items-center gap-4 border-b border-ink-800 px-4">
      <Link href="/meetings">
        <Logo />
      </Link>
      <div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-ink-300">{children}</div>
      {user && (
        <div className="flex items-center gap-3 text-sm text-ink-300">
          <span className="hidden sm:inline">{user.email}</span>
          <button
            onClick={logout}
            className="rounded-md p-1.5 hover:bg-ink-800 hover:text-ink-100"
            title="Sign out"
          >
            <LogOut className="size-4" />
          </button>
        </div>
      )}
    </header>
  );
}
