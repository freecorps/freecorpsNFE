// Componentes base do console. Regras de uso em docs/desenvolvimento/frontend.md ("Sistema visual").
// A paleta de comandos fica fora: só o shell a usa, num chunk baixado sob demanda (#566), e o
// barril a levaria ao chunk compartilhado que toda página baixa.
export { Button, IconButton, buttonClass, type ButtonSize, type ButtonVariant } from "./button";
export {
  Callout,
  Card,
  DescriptionList,
  DisabledReason,
  EmptyState,
  Page,
  PageHeader,
  Skeleton,
  SkeletonBlock,
  SkeletonText,
  StatusBadge,
  type Tone,
} from "./layout";
export { DataTable, type Column } from "./data-table";
export { Checkbox, FormField, Input, Select, Textarea, controlProps } from "./form";
export { Combobox, type ComboboxOption } from "./combobox";
export { ConfirmDialog, NoticeDialog } from "./dialog";
export { Menu, MenuGroup, MenuHeader, MenuItem, MenuRadioItem, MenuSeparator } from "./menu";
export { TabNav, Tabs, tabLinkClass, type TabItem } from "./tabs";
export { CopyButton } from "./copy-button";
export { CursorPager, NumberedPager, firstPage, type PageCursor } from "./pagination";
export { Icon, type IconName } from "./icons";
export { useTheme, setThemePreference, themeLabels, type ThemePreference } from "./theme";
export { Disclosure } from "./disclosure";
export { CodeBlock, Progress } from "./code-block";
export { RadioCard } from "./choice";
