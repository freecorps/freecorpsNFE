import { PLATFORM_PLANS } from "../../../../../platform/convex/lib/planCatalog";
import { desk, intake } from "./figures/index.ts";
import type { Figure } from "./figures/index.ts";
import { reais } from "./pricing.tsx";
import { Arrow, Iso, sandboxEntry } from "./shell.tsx";

// The picture is the console itself: two panels of one imported NF-e, cut from a screenshot of the
// sandbox with the published example (public/examples/nfe-demonstracao.xml). Phones get the same
// panel as the console draws it at 390px, so its text stays readable.
export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-field" aria-hidden="true">
        <canvas className="shader" data-shader="hero" />
      </div>
      <div className="hero-inner">
        <div className="hero-copy">
          <h1 id="hero-title">
            Receba NF-e, emita NFS-e <em>por API.</em>
          </h1>
          <p className="lead">
            Integre ao seu software as notas recebidas e a emissão de cada empresa. Teste sem
            cartão, com o fisco simulado; para valer, certificado A1 da empresa e plano a partir de{" "}
            <span className="term">{reais(PLATFORM_PLANS.essential.monthlyCents)}</span> por mês.
          </p>
          <div className="actions">
            <a className="btn btn-primary" href={sandboxEntry}>
              Testar no sandbox
              <Arrow />
            </a>
            <a className="btn btn-ghost" href="/docs/">
              Ler a documentação
            </a>
          </div>
        </div>
        <figure className="hero-shot">
          <picture>
            <source
              media="(max-width: 640px)"
              srcSet="/landing/painel-nota-celular.webp"
              width={715}
              height={459}
            />
            <img
              src="/landing/painel-nota.webp"
              width={1172}
              height={459}
              alt="Dados de uma NF-e no painel: emitente, data de emissão, data de recebimento e total de R$ 24,69."
            />
          </picture>
          <img
            className="hero-items"
            src="/landing/painel-itens.webp"
            width={1172}
            height={690}
            loading="lazy"
            alt="Itens da mesma NF-e no painel: código, NCM, CFOP, quantidade, valor unitário com dez casas decimais e total."
          />
          <figcaption>Tela do painel no sandbox, com uma NF-e fictícia.</figcaption>
        </figure>
      </div>
    </section>
  );
}

// The two services that run in Production today. Each says, in the same place, what arrives, what
// it asks for and what it leaves out: a captured NF-e may be a summary only (CAPTURE.md), and the
// issuance reaches only the national standard (ISSUANCE.md).
const services: {
  id: string;
  title: string;
  body: string;
  facts: { term: string; text: string }[];
  guides: { href: string; label: string }[];
  figure: Figure;
  label: string;
}[] = [
  {
    id: "captura",
    title: "Captura de NF-e, por empresa",
    body: "A plataforma consulta a distribuição de DF-e do fisco em nome da empresa e traz as NF-e emitidas contra o CNPJ dela.",
    facts: [
      {
        term: "Você recebe",
        text: "Itens e valores em JSON, XML original e DANFE em PDF quando a nota chega completa. O webhook avisa cada documento novo, até a cota de avisos do plano.",
      },
      {
        term: "A empresa precisa de",
        text: "Plano pago, certificado A1 e ativação no painel.",
      },
      {
        term: "Fica de fora",
        text: "É só leitura, sem manifestação. Parte das notas chega como resumo, sem itens, XML completo nem DANFE.",
      },
    ],
    guides: [{ href: "/docs/captura-nfe", label: "Guia da captura por empresa" }],
    figure: intake(),
    label: "Bandeja de entrada com folhas de XML e uma antena recebendo documentos.",
  },
  {
    id: "emissao",
    title: "Emissão de NFS-e nacional",
    body: "A plataforma monta e assina a declaração (DPS) com o certificado da empresa, envia à Sefin Nacional e acompanha a resposta.",
    facts: [
      {
        term: "Você recebe",
        text: "Número, situação, XML e DANFSe em PDF. O webhook avisa autorização, rejeição e cancelamento.",
      },
      {
        term: "A empresa precisa de",
        text: "Plano pago, certificado A1, perfil de emissão e ativação no painel.",
      },
      {
        term: "Fica de fora",
        text: "Sistemas próprios de prefeituras, NF-e e NFC-e. A cobertura depende do município e do regime da empresa, e a exportação de serviço tem data para parar.",
      },
    ],
    guides: [
      { href: "/docs/emitir-nfse", label: "Guia da emissão" },
      { href: "/docs/cobertura-nfse", label: "Conferir o município" },
    ],
    figure: desk(),
    label: "Mesa com um laptop mostrando o envio de uma NFS-e.",
  },
];

export function Services() {
  return (
    <section className="services" id="produto" aria-labelledby="services-title">
      <h2 id="services-title">Dois serviços, ativados empresa por empresa.</h2>
      <div className="services-list">
        {services.map((service) => (
          <article key={service.id} className={`service service-${service.id}`}>
            <Iso figure={service.figure} label={service.label} className="service-figure" />
            <h3>{service.title}</h3>
            <p>{service.body}</p>
            <dl>
              {service.facts.map((fact) => (
                <div key={fact.term}>
                  <dt>{fact.term}</dt>
                  <dd>{fact.text}</dd>
                </div>
              ))}
            </dl>
            <p className="service-guides">
              {service.guides.map((guide) => (
                <a key={guide.href} className="link" href={guide.href}>
                  {guide.label}
                  <Arrow />
                </a>
              ))}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}

// From the free test to a real company. Each step says what it costs or asks, so nobody finds the
// certificate or the paid plan only after signing up.
const steps: { title: string; body: string; link?: { href: string; label: string } }[] = [
  {
    title: "Teste no sandbox",
    link: { href: sandboxEntry, label: "Testar no sandbox" },
    body: "Sem custo, sem cartão e sem certificado. O fisco é simulado: a NFS-e sai sem validade, e nenhuma nota real chega pela captura da empresa.",
  },
  {
    title: "Contrate um plano",
    link: { href: "#planos", label: "Comparar os planos" },
    body: `A partir de ${reais(PLATFORM_PLANS.essential.monthlyCents)} por mês, no cartão, sem fidelidade no plano mensal.`,
  },
  {
    title: "Ative a primeira empresa",
    body: "Quem administra a organização envia o A1 e ativa, no painel, a captura, a emissão ou as duas para a empresa. Dá para desativar quando quiser.",
  },
];

export function GoLive() {
  return (
    <section className="golive" id="ativacao" aria-labelledby="golive-title">
      <h2 id="golive-title">Do teste à primeira empresa real.</h2>
      <ol>
        {steps.map((step) => (
          <li key={step.title}>
            <h3>{step.title}</h3>
            <p>{step.body}</p>
            {step.link && (
              <a className="link" href={step.link.href}>
                {step.link.label}
                <Arrow />
              </a>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

// The questions that decide a purchase, answered before the signup. Open text, not an accordion:
// a limit must not hide behind a click.
const limits: { question: string; answer: string; link?: { href: string; label: string } }[] = [
  {
    question: "O que já foi usado de verdade?",
    answer:
      "A captura de uma empresa piloto, em 22/10/2026, e duas NFS-e de teste em produção, autorizadas e depois canceladas na Sefin Nacional: uma em 08/12/2026, pelo painel, e outra no dia seguinte, pela API. As duas eram exportações de serviço. Ainda não emitimos em produção uma NFS-e de teste para tomador no Brasil.",
  },
  {
    question: "Vocês emitem nota de produto?",
    answer: "Não. A emissão é só de NFS-e nacional. As NF-e entram pela captura da empresa.",
  },
  {
    question: "Dá para emitir NFS-e de exportação?",
    answer:
      "Só por mais algum tempo. Optante do Simples emite serviço prestado até 28/02/2027. Fora do Simples, o mesmo prazo vale só para os subitens 1.03, 1.05, 1.09 e 16.01; os demais já não emitem. Para serviço prestado depois disso, recusamos a emissão enquanto o fisco não publicar como classificar a exportação no IBS/CBS.",
  },
  {
    question: "Posso importar os XML que já tenho?",
    answer:
      "Por enquanto, só no sandbox. Para abrir um XML de NF-e no navegador, sem conta, use o visualizador.",
    link: { href: "/docs/visualizar-xml-nfe", label: "Abrir o visualizador" },
  },
  {
    question: "E se a cota acabar?",
    answer:
      "Nada é cobrado a mais, e as notas recebidas continuam no painel. Cada cota para só o que ela mede, até o período seguinte: a captura da empresa, as leituras pela API ou os downloads. O aviso por webhook que ficou pausado não sai sozinho depois: você o reenvia pelo painel ou pela API.",
  },
  {
    question: "E se o armazenamento encher?",
    answer:
      "Ele não renova por mês. A captura e a emissão de todas as suas empresas, no sandbox e em produção, dividem o mesmo espaço. Sem espaço, nenhuma nota nova entra nem é emitida. Como as notas guardadas não são apagadas para abrir lugar, a saída costuma ser um plano maior.",
  },
  {
    question: "Como vocês guardam o certificado?",
    answer:
      "O A1 e a senha ficam cifrados num cofre. Quando você desativa o certificado no painel, os dois são removidos do cofre; cópias de recuperação antigas saem no prazo de retenção.",
  },
  {
    question: "Como é o suporte?",
    answer:
      "Por e-mail, igual em todos os planos. Respondemos assim que possível, sem prazo garantido.",
    link: { href: "/docs/ajuda", label: "Ajuda e condições" },
  },
];

export function Limits() {
  return (
    <section className="limits" id="limites" aria-labelledby="limits-title">
      <h2 id="limits-title">Os limites, antes de contratar.</h2>
      <dl>
        {limits.map((item) => (
          <div key={item.question}>
            <dt>{item.question}</dt>
            <dd>
              {item.answer}
              {item.link && (
                <>
                  {" "}
                  <a className="link" href={item.link.href}>
                    {item.link.label}
                    <Arrow />
                  </a>
                </>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
