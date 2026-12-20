import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const projectRoot = path.resolve(import.meta.dirname, "..");
const source = (relativePath: string) => readFileSync(path.join(projectRoot, relativePath), "utf8");

function expectBannersInOrder(file: string, text: string) {
  const announcement = text.indexOf("<AnnouncementBanner />");
  const countdown = text.indexOf("<MaintenanceCountdownBanner />");
  expect(announcement, `${file} should mount AnnouncementBanner`).toBeGreaterThan(-1);
  expect(countdown, `${file} should mount MaintenanceCountdownBanner`).toBeGreaterThan(announcement);
}

describe("maintenance countdown presentation coverage", () => {
  it("mounts the database-backed countdown below the announcement in every page shell", () => {
    expectBannersInOrder("client/src/components/PublicNav.tsx", source("client/src/components/PublicNav.tsx"));
    expectBannersInOrder("client/src/components/DashboardLayout.tsx", source("client/src/components/DashboardLayout.tsx"));
    expectBannersInOrder("client/src/pages/LocalAuth.tsx", source("client/src/pages/LocalAuth.tsx"));
    expectBannersInOrder("client/src/pages/DiscordVerify.tsx", source("client/src/pages/DiscordVerify.tsx"));
    expectBannersInOrder("client/src/pages/NotFound.tsx", source("client/src/pages/NotFound.tsx"));
  });
});
