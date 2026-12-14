import { Closing, Developers, Guarantees, Later, Paths } from "./build.tsx";
import { Pricing } from "./pricing.tsx";
import { Footer, GlowDefs, Header } from "./shell.tsx";
import { Chaos, Coverage, Demo, Documents, Hero, Pipeline } from "./story.tsx";

// The public home. Rendered to static HTML at build time (render.tsx); styles
// live in landing.css, below.css, sections/*.css and figures/*.css, behaviour in
// client.ts. Without JavaScript the page reads in its lit end state.
// Only the header and the hero wait for /landing.css in <head>. Everything after
// them is styled by /landing-below.css, linked right after the hero (#575): the
// browser paints the hero without waiting for it and holds what follows the link
// until it arrives, so no section shows unstyled.
// Order (#33): the result available today, a short demo, how it works, the models, why the
// platform starts with the XML, coverage and what each
// path needs, then the ways in (panel or API). What is not the first task (Stripe, the tax reform,
// the own installation) comes after, at a quieter scale, before the closing call.
export function HomePage() {
  return (
    <div className="landing" data-landing="">
      <GlowDefs />
      <Header />
      <main id="conteudo" tabIndex={-1}>
        <Hero />
        <link rel="stylesheet" href="/landing-below.css" />
        <Demo />
        <Pipeline />
        <Documents />
        <Chaos />
        <Coverage />
        <Paths />
        <Developers />
        <Guarantees />
        <Pricing />
        <Later />
        <Closing />
      </main>
      <Footer />
    </div>
  );
}
