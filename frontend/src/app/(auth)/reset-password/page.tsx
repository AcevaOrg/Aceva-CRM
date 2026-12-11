import type { Metadata } from "next";
import { ResetPasswordForm } from "@/features/auth/components/password-reset";
import { WelcomeSetupForm } from "@/features/auth/components/welcome-setup";

export const metadata: Metadata = { title: "New password" };

/** One address for both one-time links: a forgotten password, and (with welcome=1) a new person's first password. */
export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ welcome?: string | string[] }> }) {
  const { welcome } = await searchParams;
  return welcome === "1" ? <WelcomeSetupForm /> : <ResetPasswordForm />;
}
