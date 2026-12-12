import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { RouterProvider } from "@tanstack/react-router";
import { authClient } from "./session/auth";
import { convex } from "./lib/convex-client";
import { settledEarlyToken } from "./session/session-boot";
import { BootNotice, readBootNotice } from "./session/boot-notice";
import { captureInvitationLink } from "./session/session-handoff";
import { router } from "./routes";
import { installErrorReporting } from "./lib/error-report";
// As mesmas fontes, nos mesmos endereços, da landing e dos guias (#574).
import "./ui/fonts.css";
// Tokens primeiro (declaram a camada `ui`), depois a base e os componentes.
import "./ui/tokens.css";
import "./ui/ui.css";
// Moldura da organização, início da organização e conta (login, cadastro, textos públicos), na
// camada `ui`, na mesma ordem em que estavam no fim de `ui/ui.css`.
import "./organizations/app-shell.css";
import "./organizations/organization-home.css";
import "./session/auth-layout.css";
// Arranjos que várias telas compõem (pilha, texto de apoio, lista em cartão, linha, rodapé,
// grupo de campos, grade de opções, referência, nota secundária, motivo de recusa, lista num aviso,
// liberação e termos da captura). Vieram de `gestao.css`, `fiscal.css` e `companies.css` e entram
// logo antes de `gestao.css`.
import "./ui/patterns.css";
// Telas de gestão (organizações, membros, integrações, uso, operação), na camada `ui`.
import "./gestao.css";
// Telas fiscais (documentos, importação, emissão, exportações, referências), na camada `ui`.
import "./fiscal.css";
// Telas de cadastro (empresas, abas da empresa, primeiros passos), na camada `ui`. Fica aqui, e
// não nas páginas, porque o chunk compartilhado carregaria o CSS antes deste arquivo, antes da
// base e dos componentes, que passariam a vencer os arranjos da tela.
import "./companies/companies.css";
import { applyTheme } from "./ui/theme";

// Estilos da referência de componentes (`/console/componentes`), que só existe no
// desenvolvimento: fora do `main.css` publicado. As classes `reference-*` não colidem com
// nenhuma outra, então chegar depois do resto não muda a cascata.
if (import.meta.env.DEV) void import("./dev/component-reference.css");

// Erros fora do React chegam ao operador com a rota-modelo, nunca o endereço (#665).
installErrorReporting(() => router.state.matches.at(-1)?.routeId);

// public/theme.js já aplicou o tema; aqui só a meta theme-color e o color-scheme definitivos.
applyTheme();

// The invitation link carries its code in the fragment: keep it in memory, out of the address.
if (typeof window !== "undefined") captureInvitationLink(window.location, window.history);

const root = document.getElementById("root")!;
// The notice of console.html, the first paint while this code downloads (boot-notice.tsx).
const bootNotice = readBootNotice(root);
// With a session in this browser, its Convex token was asked while this code downloaded
// (session-boot.ts): the provider starts authenticated by it and confirms the session meanwhile.
// Any failure of that head start renders without the token, never leaves the page blank.
void settledEarlyToken()
  .catch(() => null)
  .then((initialToken) => {
    createRoot(root).render(
      <StrictMode>
        <ConvexBetterAuthProvider
          client={convex}
          authClient={authClient}
          initialToken={initialToken}
        >
          <BootNotice router={router} notice={bootNotice} />
          <RouterProvider router={router} />
        </ConvexBetterAuthProvider>
      </StrictMode>,
    );
  });
