"use client";

import { useQuery } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";

import { api, ApiError } from "./api";

/** Current user; sends the visitor to /login (and back here afterwards) when signed out. */
export function useMe() {
  const router = useRouter();
  const pathname = usePathname();
  const query = useQuery({ queryKey: ["me"], queryFn: api.me, retry: false });

  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [query.error, router, pathname]);

  return query;
}
