// Bundles loaded on demand like a lazy feature (`src/lazyFeature.ts`'s `requireFeature`) but
// with no command to proxy, so they are not in `lazy-features.mjs` (whose list the lazy-feature
// tests hold against the command stubs). Built to `out/features/<name>.js`; each needs a budget in
// `check-bundle.mjs`.
//
//   virtualServer  the wasm language server's client for virtual folders on desktop (#272),
//                  required by `src/virtualServer.ts` only when a workspace folder is virtual.
//                  Its client is the core's own `vscode-languageclient/node` (`corePackages`: the build
//                  takes the package from the core by name instead of bundling a second copy), given
//                  the worker's reader and writer as `MessageTransports`; `src/web/wasmClient.ts` is
//                  shared with the web build, which uses the browser client, so the import of
//                  `vscode-languageclient/browser` there is redirected to the core's.
//   lmBook         `bynk_search_book`'s search of the hosted Book (#299), required by
//                  `src/lmTools.ts` only when the installed `bynk` has no Book bundle.
//   lmArchitecture `bynk_get_architecture`'s `context` and `event` (#344), required by
//                  `src/lmTools.ts` only when the tool runs with one of them.
export const onDemandBundles = [
  {
    name: "virtualServer",
    entry: "src/virtualServerHost.ts",
    conditions: ["browser"],
    // The client is the core's Node `LanguageClient`, not a second copy of the library (#333).
    corePackages: { "vscode-languageclient/browser": "vscode-languageclient/node", "vscode-languageclient/node": "vscode-languageclient/node" },
  },
  { name: "lmBook", entry: "src/lmBook.ts" },
  { name: "lmArchitecture", entry: "src/lmArchitecture.ts" },
];
