// Modules that apps/docs/vite.config.ts writes at build time.
declare module "virtual:font-preloads" {
  // Addresses of the fonts root.tsx preloads: /fonts/ in dev, the hashed copies in the build.
  const paths: string[];
  export default paths;
}
