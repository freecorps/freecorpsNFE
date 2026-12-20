import defaultMdxComponents from "fumadocs-ui/mdx";
import { Step, Steps } from "fumadocs-ui/components/steps";
import type { MDXComponents } from "mdx/types";
import type { ReactNode } from "react";
import {
  ContractVersion,
  Environments,
  ErrorCodes,
  ErrorReasons,
  Op,
  Operations,
  PageRange,
  Tolerance,
  WebhookEvents,
} from "./contract.tsx";
import { XmlViewer } from "./xml-viewer.tsx";
import { MunicipalCoverage } from "./municipal-coverage.tsx";

/** A label of the panel's interface, such as a button or a menu: <Ui>Novo destino</Ui>. */
function Ui({ children }: { children: ReactNode }) {
  return <span className="ui">{children}</span>;
}

export const mdxComponents = {
  ...defaultMdxComponents,
  Step,
  Steps,
  ContractVersion,
  Environments,
  ErrorCodes,
  ErrorReasons,
  Op,
  Operations,
  PageRange,
  Tolerance,
  Ui,
  WebhookEvents,
  XmlViewer,
  MunicipalCoverage,
} satisfies MDXComponents;

declare global {
  type MDXProvidedComponents = typeof mdxComponents;
}
