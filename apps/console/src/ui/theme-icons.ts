import type { IconName } from "./icons";
import type { ThemePreference } from "./theme";

/** The icon of each theme preference, in the account menu and in the command palette. */
export const themeIcon: Record<ThemePreference, IconName> = {
  light: "sun",
  dark: "moon",
  system: "monitor",
};
