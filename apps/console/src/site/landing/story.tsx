import {
  cityHall,
  crate,
  delivery,
  desk,
  intake,
  manifest,
  plant,
  register,
  transmitter,
  truck,
  validator,
} from "./figures/index.ts";
import { brazilMap } from "./map.ts";
import { Arrow, Iso, sandboxEntry } from "./shell.tsx";

export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-field" aria-hidden="true">
        <canvas className="shader" data-shader="hero" />
      </div>
      <div className="hero-inner">
        <div className="hero-copy">
          <h1 id="hero-title">
            Suas NF-e, <em>conferidas e organizadas.</em>
          </h1>
          <p className="lead">
            Envie o XML de cada NF-e que a empresa emitiu ou recebeu. A plataforma confere o
            arquivo, guarda o original e mostra itens e valores no painel, ou entrega tudo ao seu
            sistema.
          </p>
          <div className="actions">
            <a className="btn btn-primary" href={sandboxEntry} aria-describedby="hero-demo-note">
              Experimentar com dados fictícios
              <Arrow />
            </a>
            <a className="btn btn-ghost" href="#demonstracao">
              Ver os três passos
            </a>
          </div>
          <p className="hero-note" id="hero-demo-note">
            Sem certificado. A conta nova abre na importação; a empresa e a nota de demonstração,
            fictícias, são criadas com um clique cada.
          </p>
        </div>
        <Iso
          figure={plant()}
          className="hero-figure"
          label="Linha de produção fiscal: uma pilha bagunçada de XML entra na esteira, passa pela conferência do XSD, recebe o carimbo do hash do original e sai como JSON. A antena que transmite às SEFAZ ainda está em construção."
        />
      </div>
    </section>
  );
}

// The short demo (#33): what the "Experimentar" call leads to, in the console's own labels
// (console-task.ts, onboarding.tsx, imports.tsx). The data is synthetic and needs no certificate.
const demoSteps = [
  {
    title: "Crie a conta",
    body: "Com seu nome, e-mail e senha. Depois do código de confirmação e do nome da organização, o painel abre na tarefa Importar XML, no sandbox: o ambiente de teste, em que nada vai ao fisco.",
  },
  {
    title: "Explore a demonstração",
    body: "Em Primeiros passos, Explorar demonstração cria uma empresa fictícia, com dados sintéticos e sem certificado.",
  },
  {
    title: "Importe o XML de exemplo",
    body: "Um clique em Importar o XML de exemplo. A nota fictícia aparece entre os documentos, com itens, valores exatos e o XML original.",
  },
];

export function Demo() {
  return (
    <section className="demo" id="demonstracao" aria-labelledby="demo-title">
      <div className="section-head">
        <p className="eyebrow">Demonstração · dados fictícios</p>
        <h2 id="demo-title">Veja funcionar em três passos.</h2>
        <p>
          Empresa, CNPJ e nota da demonstração são fictícios e existem só no sandbox. Nada vai ao
          fisco e nenhum certificado é pedido.
        </p>
      </div>
      <ol className="demo-steps">
        {demoSteps.map((step, i) => (
          <li key={step.title}>
            <span className="demo-n" aria-hidden="true">
              {i + 1}
            </span>
            <h3>{step.title}</h3>
            <p>{step.body}</p>
          </li>
        ))}
      </ol>
      <div className="demo-actions">
        <a className="btn btn-primary" href={sandboxEntry}>
          Experimentar com dados fictícios
          <Arrow />
        </a>
        <a className="link" href="/examples/nfe-demonstracao.xml" download>
          Baixar o XML de exemplo
        </a>
        <a className="link" href="/docs/visualizar-xml-nfe">
          Ver um XML sem criar conta
        </a>
        <a className="link" href="/docs/importar-pelo-painel">
          Passo a passo no guia
          <Arrow />
        </a>
      </div>
    </section>
  );
}

const terms = [
  "Emissor Nacional",
  "DPS",
  "NFC-e",
  "GINFES",
  "ISSNet",
  "Betha",
  "WebISS",
  "SOAP",
  "certificado A1",
  "contingência",
  "DANFE",
  "DANFSe",
  "NSU",
  "DistribuiçãoDFe",
  "rejeição 539",
  "RPS em lote",
  "ICMS",
  "ISS",
  "IBS",
  "CBS",
  "chave de acesso",
  "homologação",
  "SEFAZ-MG",
  "manifestação",
];

export function Chaos() {
  return (
    <section className="chaos" id="problema" aria-labelledby="chaos-title">
      <div className="chaos-stage">
        <canvas className="shader chaos-noise" data-shader="chaos" aria-hidden="true" />
        <ul className="chaos-terms" aria-hidden="true">
          {terms.map((term, i) => (
            <li key={term} className={`t${i + 1}`}>
              {term}
            </li>
          ))}
        </ul>
        <div className="chaos-copy">
          <h2 id="chaos-title">O Brasil tem milhares de jeitos de emitir uma nota.</h2>
          <p>
            Cada prefeitura com seu leiaute, cada estado com sua SEFAZ, certificado vencendo e a
            Reforma Tributária mudando tudo até 2033. Por isso a plataforma começa pelo que já chega
            até você: o XML.
          </p>
          <code className="chaos-call">
            <span>POST</span> /v1/imports
          </code>
        </div>
      </div>
    </section>
  );
}

const stations = [
  {
    figure: intake(),
    name: "Entrada",
    title: "XML de NF-e, NFC-e e CT-e",
    body: "Envie o XML das notas pelo painel ou pelo seu sistema, sem certificado. Com o A1, a empresa pode ativar no painel a captura das NF-e emitidas contra o CNPJ dela, sem manifestação. Parte delas chega só como resumo, sem itens.",
    label: "Bandeja de entrada com folhas de XML e uma antena recebendo documentos.",
  },
  {
    figure: validator(),
    name: "Validação",
    title: "Conferido antes de virar documento",
    body: "Cada XML passa pelo leiaute oficial e pela conferência da chave de acesso e da empresa. Quando algo não bate, a nota volta recusada com o motivo em português.",
    label:
      "Esteira com um portal de luz conferindo uma folha e um visor mostrando o leiaute sem erros.",
  },
  {
    figure: transmitter(),
    name: "Processamento",
    title: "Sem nota em dobro",
    body: "Cada arquivo entra numa fila e mostra em que pé está. Enviar o mesmo XML de novo não cria outra nota.",
    label: "Antena com um feixe de luz apontado para um prédio público.",
  },
  {
    figure: delivery(),
    name: "Entrega",
    title: "Direto no seu sistema",
    body: "A nota sai organizada, com valores exatos até o centavo, e o XML original fica guardado como chegou. Seu sistema é avisado a cada nota nova.",
    label: "Tubo pneumático levando a nota até o prédio do seu sistema, com janelas acesas.",
  },
];

export function Pipeline() {
  return (
    <section className="pipeline" id="produto" aria-labelledby="pipeline-title">
      <div className="pipeline-sticky">
        <div className="section-head">
          <h2 id="pipeline-title">Do XML ao seu sistema, em quatro estações.</h2>
        </div>
        {/* Without scroll-driven animations the track scrolls sideways; the tab stop lets the
            keyboard scroll it too (axe scrollable-region-focusable). */}
        <ol className="pipeline-track" tabIndex={0} aria-labelledby="pipeline-title">
          {stations.map((station, i) => (
            <li key={station.name} className="station">
              <Iso figure={station.figure} label={station.label} className="station-figure" />
              <div className="station-copy">
                <p className="station-name">
                  <span className="station-n" data-n={i + 1}>
                    {i + 1}
                  </span>
                  {station.name}
                </p>
                <h3>{station.title}</h3>
                <p>{station.body}</p>
              </div>
            </li>
          ))}
        </ol>
        {/* Shown only while client.ts is running: each stop brings its station into view,
            scrolling the walk while the section is pinned and the track otherwise. */}
        <ol className="pipeline-rail" aria-label="Estações">
          {stations.map((station, i) => (
            <li key={station.name}>
              <button type="button" data-station={i}>
                <span className="rail-n">{i + 1}</span>
                <span className="rail-name">{station.name}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

// Every model keeps its cell so the bento holds its shape; the ones the
// platform does not handle yet say so in the status, the code line and the body.
// The status sits next to the capability it qualifies (#33): available,
// simulated, planned or read only, by text and shape before color.
type Status = "available" | "simulated" | "planned" | "readonly";
export const statusLabels: Record<Status, string> = {
  available: "Disponível",
  simulated: "Simulada, sem validade fiscal",
  planned: "Previsto",
  readonly: "Só consulta",
};
export function StatusTag({ status, children }: { status: Status; children?: string }) {
  return <span className={`status status-${status}`}>{children ?? statusLabels[status]}</span>;
}

const documents: {
  cls: string;
  status: Status;
  name: string;
  code: string;
  body: string;
  figure: ReturnType<typeof crate>;
  label: string;
}[] = [
  {
    cls: "doc-nfe",
    status: "available",
    name: "NF-e",
    code: "modelo 55 · importação",
    body: "Venda e circulação de mercadoria. Importação do XML e captura para a empresa que a ativa, com itens, valores exatos e o original guardado.",
    figure: crate(),
    label: "Pilha de caixas de mercadoria com uma etiqueta acesa.",
  },
  {
    cls: "doc-nfce",
    status: "available",
    name: "NFC-e",
    code: "modelo 65 · importação",
    body: "Cupom do varejo. Importação do XML da nota completa, com itens e valores exatos. Resumo, eventos e DANFE da NFC-e ficam fora.",
    figure: register(),
    label: "Caixa registradora com o visor aceso.",
  },
  {
    cls: "doc-nfse",
    status: "available",
    name: "NFS-e Nacional",
    code: "DPS · Sefin Nacional",
    body: "Emissão e cancelamento na Sefin Nacional, com validade fiscal só para a empresa que ativa a emissão real no painel, com o certificado A1 dela. No sandbox, um simulador responde no lugar do fisco.",
    figure: desk(),
    label: "Mesa com um laptop mostrando o envio de uma DPS.",
  },
  {
    cls: "doc-cte",
    status: "available",
    name: "CT-e",
    code: "modelos 57 e 67 · importação",
    body: "Transporte de carga e CT-e OS. Importação do XML e dos eventos, sem itens. O DACTE fica fora.",
    figure: truck(),
    label: "Caminhão de carga com os faróis acesos.",
  },
  {
    cls: "doc-mdfe",
    status: "planned",
    name: "MDF-e",
    code: "modelo 58 · previsto",
    body: "Previsto, sem data. Ainda não é importado.",
    figure: manifest(),
    label: "Carreta com um manifesto aceso na lateral.",
  },
  {
    cls: "doc-municipal",
    status: "readonly",
    name: "NFS-e municipal",
    code: "lote ABRASF · retirado",
    body: "A importação de lotes ABRASF foi retirada com a troca dos sistemas municipais pela NFS-e nacional. As notas já importadas continuam para consulta.",
    figure: cityHall(),
    label: "Prefeitura com colunas e prédios vizinhos de janelas acesas.",
  },
];

export function Documents() {
  return (
    <section className="documents" id="documentos" aria-labelledby="documents-title">
      <div className="section-head">
        <h2 id="documents-title">Quatro modelos importados, um emitido.</h2>
        <p>
          NF-e, NFC-e, CT-e e CT-e OS entram pela importação do XML. A NFS-e nacional é emitida na
          Sefin Nacional pela empresa que ativa a emissão real. O MDF-e aparece marcado como
          previsto.
        </p>
      </div>
      <ul className="bento">
        {documents.map((doc) => (
          <li key={doc.name} className={`bento-cell ${doc.cls}`}>
            <div className="bento-copy">
              <StatusTag status={doc.status} />
              <h3>{doc.name}</h3>
              <p className="bento-code">{doc.code}</p>
              <p>{doc.body}</p>
            </div>
            <Iso figure={doc.figure} label={doc.label} className="bento-figure" />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Coverage() {
  const map = brazilMap();
  return (
    <section className="coverage" id="cobertura" aria-labelledby="coverage-title">
      <canvas className="shader coverage-glow" data-shader="coverage" aria-hidden="true" />
      <div className="coverage-inner">
        <div className="coverage-copy">
          <h2 id="coverage-title">Cobertura, sem arredondar.</h2>
          <p>
            Hoje a plataforma importa NF-e (modelo 55), NFC-e (65), CT-e (57) e CT-e OS (67) e emite
            NFS-e nacional para a empresa que ativa a emissão real. A primeira captura real de NF-e
            foi de uma empresa piloto, em 22/10/2026. As NFS-e de teste em produção foram duas
            exportações do Simples de Campinas: a primeira, pedida pelo painel, foi autorizada e
            cancelada pela Sefin Nacional em 08/12/2026; a segunda, pela API, em 09/12/2026. A
            transmissão às SEFAZ e aos sistemas próprios das prefeituras está em construção.{" "}
            <a href="/docs/cobertura-nfse">Consultar cobertura de NFS-e por município</a>
          </p>
          <dl className="stats">
            <div>
              <dt>modelos importados</dt>
              <dd>4</dd>
            </div>
            <div>
              <dt>modelo emitido</dt>
              <dd>1</dd>
            </div>
            <div>
              <dt>NFS-e de teste em produção, canceladas</dt>
              <dd>2</dd>
            </div>
          </dl>
        </div>
        <figure className="coverage-map">
          <svg
            className="map"
            viewBox={map.viewBox}
            role="img"
            aria-label="Mapa do Brasil e seus estados. De Campinas, onde roda a homologação da NFS-e, sai uma rota para cada capital. As rotas mostram o caminho em construção, não notas emitidas."
            dangerouslySetInnerHTML={{ __html: map.svg }}
          />
          <figcaption>
            <span className="key-origin">homologação em Campinas</span>
            <span className="key-capital">capitais em construção</span>
          </figcaption>
        </figure>
      </div>
      <Needs />
    </section>
  );
}

// What each path asks for, with its status next to it (#33). Captured NF-e may arrive as a summary
// only (CAPTURE.md): the page never promises the full XML, manifestation or unlimited history.
const needs: {
  path: string;
  status: Status;
  statusText?: string;
  body: string;
  guide?: { href: string; label: string };
}[] = [
  {
    path: "Experimentar",
    status: "available",
    body: "Só a conta. A empresa e a nota de demonstração são fictícias, sem certificado.",
  },
  {
    path: "Importar as suas notas",
    status: "available",
    body: "O XML de cada NF-e, NFC-e ou CT-e, enviado pelo painel ou pela API. Sem certificado.",
  },
  {
    path: "Capturar as NF-e da empresa",
    status: "available",
    statusText: "Disponível por empresa",
    body: "Um plano ativo na organização, escolhido no painel, em Uso e plano; o certificado A1 da empresa e a ativação no painel por quem a administra. A captura não manifesta pela empresa, e parte das notas chega só como resumo, sem itens nem XML completo.",
    guide: { href: "/docs/captura-nfe", label: "Como a empresa ativa a captura" },
  },
  {
    path: "Integrar o seu sistema",
    status: "available",
    body: "Uma chave de API de um projeto, criada no painel, e o ambiente sandbox para testar.",
  },
  {
    path: "Emitir NFS-e",
    status: "available",
    statusText: "Disponível por empresa",
    body: "O perfil de emissão e o certificado A1 da empresa, e a ativação da emissão real no painel por quem a administra, com o aceite dos termos. Só então a nota tem validade fiscal; no sandbox, um simulador responde no lugar do fisco.",
    guide: { href: "/docs/emitir-nfse", label: "Como a empresa ativa a emissão" },
  },
];

function Needs() {
  return (
    <div className="needs">
      <header className="needs-head">
        <h3 id="needs-title">O que cada caminho pede</h3>
        <a className="link" href="#em-construcao">
          O que ainda está em construção
          <Arrow />
        </a>
      </header>
      <dl className="needs-list" aria-labelledby="needs-title">
        {needs.map((need) => (
          <div key={need.path}>
            <dt>
              {need.path}
              <StatusTag status={need.status}>{need.statusText}</StatusTag>
            </dt>
            <dd>
              {need.body}
              {need.guide && (
                <>
                  {" "}
                  <a className="link" href={need.guide.href}>
                    {need.guide.label}
                    <Arrow />
                  </a>
                </>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
