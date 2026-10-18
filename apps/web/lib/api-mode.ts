// NEXT_PUBLIC_API_MODE=mock is a synthetic sandbox that accepts any email and a password of eight characters
// (the role is taken from the email prefix). It must never ship: a production build with the flag fails at
// build time instead of silently bypassing authentication.
export type ApiMode = "live" | "mock";

export function resolveApiMode(flag: string | undefined, nodeEnv: string | undefined): ApiMode {
  if (flag !== "mock") return "live";
  if (nodeEnv === "production") {
    throw new Error("NEXT_PUBLIC_API_MODE=mock is not allowed in a production build (it bypasses sign-in). Unset it or use a development build.");
  }
  return "mock";
}
