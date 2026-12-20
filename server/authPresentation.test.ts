import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const authPagePath = path.resolve(import.meta.dirname, "../client/src/pages/LocalAuth.tsx");
const signInCardPath = path.resolve(import.meta.dirname, "../client/src/components/ui/sign-in-card-2.tsx");
const authStylesPath = path.resolve(import.meta.dirname, "../client/src/auth-refresh.css");

describe("Qronos authentication presentation", () => {
  const authPage = readFileSync(authPagePath, "utf8");
  const signInCard = readFileSync(signInCardPath, "utf8");
  const authStyles = readFileSync(authStylesPath, "utf8");

  it("presents GitHub as the main account entry method on the sign-in card", () => {
    expect(authPage).toContain('import { SignInCard } from "@/components/ui/sign-in-card-2"');
    expect(signInCard).toContain("Continue with GitHub");
    expect(signInCard).toContain("Sign in with verified GitHub");
    expect(signInCard).not.toContain("Sign in with email");
    expect(signInCard).not.toContain("Create account with email");
  });

  it("retains the secure GitHub authorization, account-age, and referral hooks", () => {
    expect(authPage).toContain("GitHub accounts must be at least 3 months old");
    expect(authPage).toContain("verified permanent email address");
    expect(authPage).toContain("window.location.assign(`/api/auth/github${referralQuery}`)");
    expect(authPage).not.toContain("register.mutateAsync");
    expect(authPage).not.toContain("login.mutateAsync");
  });

  it("keeps the artwork-led layout responsive for mobile users", () => {
    expect(authStyles).toContain(".local-auth-showcase");
    expect(authStyles).toContain(".local-auth-artwork");
    expect(authStyles).toContain("@media (max-width: 900px)");
    expect(authStyles).toContain("@media (max-width: 520px)");
  });

  it("renders the shared announcement and maintenance countdown before the auth flow", () => {
    expect(authPage).toContain('import { AnnouncementBanner } from "@/components/AnnouncementBanner"');
    expect(authPage).toContain('import { MaintenanceCountdownBanner } from "@/components/MaintenanceCountdownBanner"');
    expect(authPage).toContain("<AnnouncementBanner />");
    expect(authPage).toContain("<MaintenanceCountdownBanner />");
  });
});
