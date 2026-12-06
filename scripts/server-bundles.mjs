// Bundles loaded on demand like a lazy feature (`src/lazyFeature.ts`'s `requireFeature`) but
// with no command to proxy, so they are not in `lazy-features.mjs` (whose list the lazy-feature
// tests hold against the command stubs). Built to `out/features/<name>.js`; each needs a budget in
// `check-bundle.mjs`.
//
//   virtualServer  the wasm language server's client for virtual folders on desktop (#272),
//                  required by `src/virtualServer.ts` only when a workspace folder is virtual.
//                  Its client is the browser language client (the worker speaks over `postMessage`),
//                  whose package entry is under the `browser` condition.
export const onDemandBundles = [{ name: "virtualServer", entry: "src/virtualServerHost.ts", conditions: ["browser"] }];
