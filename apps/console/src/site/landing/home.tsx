import { Closing, Developers } from "./build.tsx";
import { Pricing } from "./pricing.tsx";
import { Footer, GlowDefs, Header } from "./shell.tsx";
import { GoLive, Hero, Limits, Services } from "./story.tsx";

// The public home. Rendered to static HTML at build time (render.tsx); styles
// live in landing.css, below.css, figures.css, sections/*.css and figures/*.css, behaviour in
// client.ts. Without JavaScript the page reads in its lit end state.
// Only the header and the hero wait for /landing.css in <head>. Everything after
// them is styled by /landing-below.css, linked right after the hero (#575): the
// browser paints the hero without waiting for it and holds what follows the link
// until it arrives, so no section shows unstyled.
// Order: what it does, the two services sold in Production with what each asks and leaves out,
// the code, how a company goes from the sandbox to Production, the price, the limits. Nothing
// that is not sold today gets a section (docs/plataforma/PUBLIC.md).
export function HomePage() {
  return (
    <div className="landing" data-landing="">
      <GlowDefs />
      <Header />
      <main id="conteudo" tabIndex={-1}>
        <Hero />
        <link rel="stylesheet" href="/landing-below.css" />
        <Services />
        <Developers />
        <GoLive />
        <Pricing />
        <Limits />
        <Closing />
      </main>
      <Footer />
    </div>
  );
}
