import { createOpenAPIPage } from "fumadocs-openapi/ui";
import {
  useCodeUsage,
  useExampleRequests,
  useOperation,
  useResponseExamples,
} from "fumadocs-openapi/operation";
import { createCodeUsageGeneratorRegistry } from "fumadocs-openapi/requests/generators";
import { curl } from "fumadocs-openapi/requests/generators/curl";
import { javascript } from "fumadocs-openapi/requests/generators/javascript";
import { CodeBlock, Pre } from "fumadocs-ui/components/codeblock";
import { useCopyButton } from "fumadocs-ui/utils/use-copy-button";
import { useId, useState, type ReactNode } from "react";
import { codeClasses, codeTheme } from "../lib/code-theme.ts";
import { highlightExample } from "../lib/example-highlight.ts";
import { DescriptionMarkdown } from "./description-markdown.tsx";

// Examples in curl and fetch, the two the guides use.
const codeUsages = createCodeUsageGeneratorRegistry();
codeUsages.add("curl", curl);
codeUsages.add("js", javascript);

// Shiki stays configured for code the library itself renders (a fenced block
// in a contract description); the contract has none today, so it never loads.
const shikiOptions = {
  themes: { light: codeTheme, dark: codeTheme },
  defaultColor: "dark" as const,
  transformers: [codeClasses],
};

// The example column, in place of the library's (UsageTabs): its selects are
// Base UI comboboxes without an accessible name, and its labels come in
// English. Native selects carry their own name and keyboard. The code is
// coloured by example-highlight.ts, synchronously, in the prerender and in
// the browser alike: the HTML arrives finished and nothing swaps later.
function ExampleCode({ lang, code, label }: { lang: string; code: string; label: string }) {
  return (
    <CodeBlock
      className="shiki api-example-code"
      keepBackground={false}
      allowCopy={false}
      viewportProps={{ "aria-label": label }}
    >
      <Pre>
        <code>
          {highlightExample(code, lang).map((line, index) => (
            <span key={index} className="line">
              {line.map((token, at) => (
                <span key={at} className={token.className}>
                  {token.text}
                </span>
              ))}
            </span>
          ))}
        </code>
      </Pre>
    </CodeBlock>
  );
}

// The language picked stays for the next reference page in the same visit.
let chosenLanguage: string | undefined;

function Picker({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  if (options.length < 2) return <span className="api-example-fixed">{options[0]?.label}</span>;
  return (
    <select
      className="api-example-select"
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

// In the card's title bar, as in the library: over the code it would cover
// the end of the first line.
function CopyButton({ text }: { text: string }) {
  const [copied, onClick] = useCopyButton(() => navigator.clipboard.writeText(text));
  return (
    <button type="button" className="api-example-copy" aria-live="polite" onClick={onClick}>
      {/* The clipboard and check icons of the guides' code blocks (Lucide). */}
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {copied ? (
          <path d="M20 6 9 17l-5-5" />
        ) : (
          <>
            <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
            <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
          </>
        )}
      </svg>
      <span className="sr-only">{copied ? "Código copiado" : "Copiar código"}</span>
    </button>
  );
}

function Card({
  title,
  controls,
  copy,
  children,
}: {
  title: string;
  controls: ReactNode;
  copy?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="api-example-card" aria-labelledby={id}>
      <header className="api-example-head">
        <h2 id={id} className="api-example-title">
          {title}
        </h2>
        {controls}
        {copy && <CopyButton text={copy} />}
      </header>
      {children}
    </section>
  );
}

function RequestExample() {
  const { codeUsages: generators } = useOperation();
  const requests = useExampleRequests();
  const languages = Array.from(generators.map(), ([value, item]) => ({
    value,
    label: item.label ?? item.lang,
  }));
  const [language, setLanguage] = useState(
    languages.some((item) => item.value === chosenLanguage) ? chosenLanguage! : languages[0]?.value,
  );
  const code = useCodeUsage(language ?? "");
  if (!language) return null;
  return (
    <Card
      title="Exemplo de requisição"
      copy={code}
      controls={
        <>
          {/* A single example carries the library's name ("Default"): nothing to choose. */}
          {requests.items.length > 1 && (
            <Picker
              label="Requisição de exemplo"
              value={requests.selected ?? ""}
              options={requests.items.map((item) => ({ value: item.id, label: item.name }))}
              onChange={requests.select}
            />
          )}
          <Picker
            label="Linguagem do exemplo"
            value={language}
            options={languages}
            onChange={(value) => {
              chosenLanguage = value;
              setLanguage(value);
            }}
          />
        </>
      }
    >
      <ExampleCode
        lang={generators.get(language)!.lang}
        code={code ?? ""}
        label="Código da requisição de exemplo"
      />
    </Card>
  );
}

function ResponseExample() {
  const tabs = useResponseExamples();
  const [status, setStatus] = useState(tabs[0]?.code);
  const [index, setIndex] = useState(0);
  const tab = tabs.find((item) => item.code === status) ?? tabs[0];
  if (!tab) return null;
  const examples = tab.examples ?? [];
  const example = examples[index] ?? examples[0];
  const body = example ? JSON.stringify(example.sample, null, 2) : undefined;
  return (
    <Card
      title="Resposta de exemplo"
      copy={body}
      controls={
        <Picker
          label="Status da resposta de exemplo"
          value={tab.code}
          options={tabs.map((item) => ({ value: item.code, label: item.code }))}
          onChange={(value) => {
            setStatus(value);
            setIndex(0);
          }}
        />
      }
    >
      {examples.length > 1 && (
        <div className="api-example-variants">
          <Picker
            label="Variante da resposta"
            value={String(index)}
            options={examples.map((item, i) => ({
              value: String(i),
              label: typeof item.label === "string" ? item.label : `Exemplo ${i + 1}`,
            }))}
            onChange={(value) => setIndex(Number(value))}
          />
        </div>
      )}
      {body !== undefined ? (
        <ExampleCode lang="json" code={body} label="Corpo da resposta de exemplo" />
      ) : (
        <p className="api-example-empty">Sem corpo.</p>
      )}
    </Card>
  );
}

function ApiExample() {
  return (
    <div className="api-example not-prose">
      <RequestExample />
      <ResponseExample />
    </div>
  );
}

// Reference pages are read only: no playground. Requests from the docs origin
// to the API would need connect-src for it, and an API key typed into a docs
// page is not something to encourage. The playground, the library's example
// column and its remark pipeline stay out of the bundle (vite.config.ts,
// `openapiSubstitutes`): turning one back on here means removing its rule there.
export const OpenAPIPage = createOpenAPIPage({
  playground: { enabled: false },
  codeUsages,
  shikiOptions,
  components: { Markdown: DescriptionMarkdown },
  content: { renderAPIExampleLayout: () => <ApiExample /> },
});
