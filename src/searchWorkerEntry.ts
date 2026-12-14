// Entry point for the search worker bundle.
//
// vite.config.ts bundles this file on its own (search + calc +
// searchPool only, no React) and embeds the result as a string in
// the virtual:search-worker-code module; searchPool.ts starts
// workers from a Blob URL of that string, so no extra asset has to
// be deployed and the same build works under macro/ and macro-dev/.
// Importing search.ts registers the task executor, and
// searchPool.ts installs the message handler because there is no
// document inside a worker.

import "./search";
