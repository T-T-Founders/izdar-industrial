"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useSession } from "@/lib/session";

export default function Index() {
  const { user } = useSession();
  const router = useRouter();
  useEffect(() => { router.replace(user ? "/workspace" : "/login"); }, [user, router]);
  return null;
}
