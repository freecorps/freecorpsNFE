import { useTheme } from "fumadocs-ui/provider/base";
import { useEffect, useSyncExternalStore } from "react";

// Claro, Escuro or Sistema, as in the panel's account settings, under the same storage key
// (root.tsx): a choice made in either place holds in both. Fumadocs' own switch has icon
// buttons with no pressed state, so a screen reader could not tell which one is on.
const options = [
  {
    value: "light",
    label: "Claro",
    icon: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </>
    ),
  },
  {
    value: "dark",
    label: "Escuro",
    icon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />,
  },
  {
    value: "system",
    label: "Sistema",
    icon: (
      <>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </>
    ),
  },
] as const;

const subscribe = () => () => {};

export function ThemeChoice() {
  const { theme, setTheme } = useTheme();
  // The prerendered page cannot know the stored choice: no button is pressed until hydration.
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return (
    <div role="group" aria-label="Tema" className="theme-choice">
      {options.map(({ value, label, icon }) => (
        <button
          key={value}
          type="button"
          className="theme-choice__option"
          aria-label={label}
          title={label}
          aria-pressed={hydrated ? (theme ?? "system") === value : undefined}
          onClick={() => setTheme(value)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {icon}
          </svg>
        </button>
      ))}
    </div>
  );
}

// The colours of the two theme-color metas in root.tsx, which follow the system. With an
// explicit choice, the browser bar follows the page instead, as in the panel (theme.ts).
const barColor = { light: "#f7f8f4", dark: "#09100d" } as const;

export function ThemeColor() {
  const { theme, resolvedTheme } = useTheme();
  useEffect(() => {
    const chosen = theme === "light" || theme === "dark" ? theme : undefined;
    for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
      meta.content = barColor[chosen ?? (meta.media.includes("dark") ? "dark" : "light")];
  }, [theme, resolvedTheme]);
  return null;
}
