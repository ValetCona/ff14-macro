/// <reference types="vite/client" />

declare module "*.css";

declare module "*.svg" {
  const src: string;
  export default src;
}

// The auto-build search worker, bundled at build time and embedded as
// a string (see vite.config.ts); searchPool.ts starts workers from a
// Blob URL of this code.
declare module "virtual:search-worker-code" {
  export const SEARCH_WORKER_CODE: string;
}
