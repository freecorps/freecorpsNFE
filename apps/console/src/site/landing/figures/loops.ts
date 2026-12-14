// Restarts a figure's own loops from the top. Scroll-driven animations on the
// figure (below.css colours the pipeline figures in as you scroll) follow the
// scroll instead of time, reject a time and are left alone.
export function restartLoops(svg: Element): void {
  for (const animation of svg.getAnimations({ subtree: true }))
    if (animation.timeline === document.timeline) animation.currentTime = 0;
}
