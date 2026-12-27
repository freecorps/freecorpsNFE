import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { taskEntryHref } from "../../../console/src/console-task.ts";
import {
  formatBRL,
  formatBRLExact,
  formatCnpj,
  formatCpf,
  formatDecimal,
  formatIsoDate,
  groupKey,
} from "../../../console/src/lib/format.ts";
import {
  decodeNfeXml,
  problemMessage,
  readNfe,
  ViewerError,
  type ViewedNfe,
  type ViewedParty,
  VIEWER_MAX_BYTES,
} from "../lib/nfe-viewer.ts";

// Visualizador de XML de NF-e (#423). O arquivo é lido pelo navegador com `File.arrayBuffer` e
// interpretado pelo `DOMParser` nativo: nada é enviado, gravado nem registrado. A única
// requisição é a do XML de exemplo, um arquivo público do próprio site.

/** Endereço de entrada da importação, o mesmo das páginas de termos fiscais. */
export const importEntry = taskEntryHref("importar");
export const exampleXml = "/examples/nfe-demonstracao.xml";

type State =
  | { kind: "empty" }
  | { kind: "reading" }
  | { kind: "error"; message: string }
  // `away`: a pessoa levou o foco para outro lugar durante a leitura, e a nota não o puxa.
  | { kind: "read"; name: string; nfe: ViewedNfe; away?: boolean };

const parseXml = (xml: string) => new DOMParser().parseFromString(xml, "application/xml");

function readBytes(bytes: Uint8Array, name: string): State {
  try {
    return { kind: "read", name, nfe: readNfe(decodeNfeXml(bytes), parseXml) };
  } catch (error) {
    if (error instanceof ViewerError) return { kind: "error", message: problemMessage(error) };
    return { kind: "error", message: "Não foi possível ler o arquivo." };
  }
}

export function XmlViewer() {
  const inputId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<State>({ kind: "empty" });
  // O HTML pré-renderizado chega sem JavaScript: o seletor só habilita depois da hidratação.
  const [ready, setReady] = useState(false);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    setReady(true);
    // Um arquivo solto fora da área faria o navegador abri-lo no lugar da página.
    const stop = (event: Event) => event.preventDefault();
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => {
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  }, []);
  // Durante a leitura os controles ficam `aria-disabled`, nunca `disabled`: o navegador tiraria o
  // foco do que a pessoa acabou de usar, e uma falha a deixaria no `body` (#1297).
  const reading = state.kind === "reading";
  const busy = !ready || reading;

  /** Começa a leitura e devolve quem mostra o desfecho dela. */
  function start() {
    const from = document.activeElement;
    setState({ kind: "reading" });
    return (next: State) => {
      const now = document.activeElement;
      // No `body`, a pessoa saiu com um clique fora, a menos que o controle focado tenha sumido
      // com a nota anterior.
      const away = now !== from && (now !== document.body || from?.isConnected === true);
      setState(next.kind === "read" ? { ...next, away } : next);
    };
  }
  async function open(file: File) {
    const settle = start();
    if (file.size > VIEWER_MAX_BYTES) {
      settle({ kind: "error", message: problemMessage(new ViewerError("too-large")) });
      return;
    }
    try {
      settle(readBytes(new Uint8Array(await file.arrayBuffer()), file.name));
    } catch {
      settle({ kind: "error", message: "O navegador não conseguiu abrir o arquivo." });
    }
  }
  async function openExample() {
    if (busy) return;
    const settle = start();
    try {
      const response = await fetch(exampleXml);
      if (!response.ok) throw new Error(String(response.status));
      settle(
        readBytes(new Uint8Array(await response.arrayBuffer()), "nfe-demonstracao.xml (fictícia)"),
      );
    } catch {
      settle({
        kind: "error",
        message: "Não foi possível baixar o XML de exemplo. Tente de novo.",
      });
    }
  }
  function clear() {
    // O botão focado sai da página com a nota: o foco volta ao controle que abre outra.
    picker.current?.focus();
    setState({ kind: "empty" });
  }
  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file && !busy) void open(file);
  }

  return (
    <div className="xml-viewer not-prose">
      <div
        className="xml-viewer__drop"
        data-dragging={dragging || undefined}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        <p className="xml-viewer__lead">
          Escolha o XML da NF-e ou arraste o arquivo para cá. Ele é lido neste navegador e não é
          enviado a lugar nenhum.
        </p>
        <div className="xml-viewer__actions">
          <label
            className="pill pill-primary xml-viewer__pick"
            htmlFor={inputId}
            aria-disabled={busy || undefined}
          >
            Escolher arquivo XML
          </label>
          <input
            ref={picker}
            id={inputId}
            className="xml-viewer__input"
            type="file"
            accept=".xml,application/xml,text/xml"
            disabled={!ready}
            aria-disabled={reading || undefined}
            onClick={(event) => {
              if (busy) event.preventDefault();
            }}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file && !busy) void open(file);
            }}
          />
          <button
            type="button"
            className="pill"
            disabled={!ready}
            aria-disabled={reading || undefined}
            onClick={() => void openExample()}
          >
            Usar a nota de exemplo
          </button>
        </div>
        <noscript>
          <p className="xml-viewer__note">
            O visualizador precisa de JavaScript, porque a leitura acontece no seu navegador.
          </p>
        </noscript>
      </div>
      <div aria-live="polite">
        {state.kind === "reading" ? <p className="xml-viewer__note">Lendo o arquivo…</p> : null}
        {state.kind === "error" ? (
          <div className="xml-viewer__error">
            <p className="xml-viewer__error-title">Não deu para mostrar esta nota</p>
            <p>{state.message}</p>
          </div>
        ) : null}
        {state.kind === "read" && state.away ? (
          <p className="sr-only">A NF-e {state.nfe.number} foi aberta nesta página.</p>
        ) : null}
      </div>
      {state.kind === "read" ? (
        <NfeView name={state.name} nfe={state.nfe} takeFocus={!state.away} onClear={clear} />
      ) : null}
    </div>
  );
}

const partyDocument = (party: ViewedParty) =>
  party.kind === "CNPJ"
    ? formatCnpj(party.document)
    : party.kind === "CPF"
      ? formatCpf(party.document)
      : party.document || "Não informado";

function Fields({ items }: { items: Array<[term: string, value: ReactNode] | null> }) {
  return (
    <dl className="xml-viewer__fields">
      {items.flatMap((item) =>
        item && item[1] !== null && item[1] !== ""
          ? [
              <div key={item[0]}>
                <dt>{item[0]}</dt>
                <dd>{item[1]}</dd>
              </div>,
            ]
          : [],
      )}
    </dl>
  );
}

function Party({ title, party }: { title: string; party: ViewedParty }) {
  const place = [party.city, party.uf].filter(Boolean).join(" · ");
  return (
    <section className="xml-viewer__panel" aria-label={title}>
      <h3>{title}</h3>
      <Fields
        items={[
          ["Nome", party.name],
          [
            party.kind === "idEstrangeiro" ? "Id. estrangeiro" : party.kind,
            <span className="xml-viewer__mono">{partyDocument(party)}</span>,
          ],
          ["Inscrição estadual", party.stateRegistration],
          ["Município", place || null],
        ]}
      />
    </section>
  );
}

/** A nota lida, com os mesmos formatos do console (documents.tsx): BRL, unitário exato, data sem fuso. */
export function NfeView({
  name,
  nfe,
  takeFocus = true,
  onClear,
}: {
  name: string;
  nfe: ViewedNfe;
  takeFocus?: boolean;
  onClear?: () => void;
}) {
  // Quem usa leitor de tela ou teclado vai direto à nota lida.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (takeFocus) heading.current?.focus();
  }, [nfe, takeFocus]);
  return (
    <div className="xml-viewer__result">
      <div className="xml-viewer__head">
        <div>
          <h2 className="eyebrow xml-viewer__title" ref={heading} tabIndex={-1}>
            NF-e {nfe.number} · série {nfe.series}
          </h2>
          <p className="xml-viewer__file">{name}</p>
        </div>
        {onClear ? (
          <button type="button" className="pill" onClick={onClear}>
            Fechar esta nota
          </button>
        ) : null}
      </div>
      {nfe.environment === "2" ? (
        <p className="xml-viewer__note xml-viewer__note--strong">
          Emitida em homologação (tpAmb 2): nota de teste, sem validade fiscal.
        </p>
      ) : null}
      <section className="xml-viewer__panel" aria-label="Dados da nota">
        <h3>Dados da nota</h3>
        <Fields
          items={[
            ["Chave de acesso", <span className="xml-viewer__mono">{groupKey(nfe.key)}</span>],
            ["Data de emissão", formatIsoDate(nfe.issuedAt)],
            ["Natureza da operação", nfe.operation],
            [
              "Valor total da NF-e",
              <span className="xml-viewer__num">{formatBRL(nfe.total)}</span>,
            ],
            // Como no console: a linha aparece mesmo quando o XML não declara o vNFTot.
            [
              "Valor total da NF-e com IBS/CBS/IS",
              nfe.totalWithTaxes === null ? (
                "Não informado no XML"
              ) : (
                <span className="xml-viewer__num">{formatBRL(nfe.totalWithTaxes)}</span>
              ),
            ],
            [
              "Protocolo no arquivo",
              !nfe.protocol
                ? "Sem protocolo de autorização (XML sem nfeProc)"
                : !nfe.protocol.matches
                  ? "O protocolo do arquivo é de outra chave ou de outro ambiente e não vale para esta nota"
                  : `${nfe.protocol.status}${nfe.protocol.reason ? ` · ${nfe.protocol.reason}` : ""}${nfe.protocol.number ? ` · nº ${nfe.protocol.number}` : ""}`,
            ],
          ]}
        />
      </section>
      <div className="xml-viewer__parties">
        <Party title="Emitente" party={nfe.issuer} />
        {nfe.recipient ? (
          <Party title="Destinatário" party={nfe.recipient} />
        ) : (
          <section className="xml-viewer__panel" aria-label="Destinatário">
            <h3>Destinatário</h3>
            <p className="xml-viewer__note">Não informado no XML.</p>
          </section>
        )}
      </div>
      <section className="xml-viewer__panel" aria-label="Itens">
        <h3>
          Itens <span className="xml-viewer__count">{nfe.items.length}</span>
        </h3>
        <ol className="xml-viewer__items">
          {nfe.items.map((item) => (
            <li key={item.item}>
              <p className="xml-viewer__item-title">
                {item.item}. {item.description}
              </p>
              <Fields
                items={[
                  [
                    "Código · NCM · CFOP",
                    <span className="xml-viewer__mono">
                      {item.code} · {item.ncm} · {item.cfop}
                    </span>,
                  ],
                  [
                    "Quantidade",
                    <span className="xml-viewer__num">
                      {formatDecimal(item.quantity)} {item.unit}
                    </span>,
                  ],
                  [
                    "Unitário",
                    <span className="xml-viewer__num">{formatBRLExact(item.unitPrice)}</span>,
                  ],
                  ["Total", <span className="xml-viewer__num">{formatBRL(item.total)}</span>],
                ]}
              />
            </li>
          ))}
        </ol>
      </section>
      <section className="xml-viewer__panel" aria-label="Totais">
        <h3>Totais</h3>
        <Fields
          items={nfe.totals.map(({ tag, label, kind, value }) => [
            label,
            <span className="xml-viewer__num" data-tag={tag}>
              {kind === "quantity" ? formatDecimal(value) : formatBRL(value)}
            </span>,
          ])}
        />
      </section>
      <div className="xml-viewer__next">
        <p>
          O visualizador não guarda a nota, não confere o schema nem a assinatura e não consulta o
          fisco. Para guardar o XML original com itens, valores exatos e histórico, importe a nota
          na plataforma.
        </p>
        <a className="pill pill-primary" href={importEntry}>
          Importar e guardar o original
        </a>
      </div>
    </div>
  );
}
