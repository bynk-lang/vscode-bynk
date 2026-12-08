// #333 slice 2: the `vscode`-free logic of the Project view's shell (`projectTreeShell.ts`).
//
// The `bynk.project` view is contributed, so VS Code restores it and calls its provider at
// activation when it is visible. The provider is a shell: it answers from the body
// (`projectTree.ts`, built as `out/features/projectTree.js`) once that has loaded, and the
// first `getChildren` is what loads it. Nothing here imports the body.

/** The scheme of the read-only documents that show a class's stored and declared shapes
 *  (Compare Stored Shape). The document's text travels in the URI's query, so the provider
 *  holds no state and a restored tab of such a document is served without the body. */
export const LOCKED_SHAPE_SCHEME = "bynk-locked-shape";

/** What the shell asks of the body's provider. */
export interface DeferredBody<N, I> {
  getChildren(node?: N): Promise<N[]> | N[];
  getTreeItem(node: N): I;
}

/** A tree data provider whose body loads on the first call into the model. A body that
 *  cannot load is an empty tree (the failure itself is reported by `lazyFeature`), never
 *  a thrown error in the view. */
export class DeferredTree<N, I> {
  private body: DeferredBody<N, I> | undefined;

  /** `ensure` loads the body and resolves to whether it is loaded now; `placeholder`
   *  is the item for a node asked about before there is a body (which VS Code does not
   *  do: it asks only about nodes `children` returned). */
  constructor(
    private readonly ensure: () => Promise<boolean>,
    private readonly placeholder: () => I,
  ) {}

  /** Called by the body's registration, which runs inside `ensure`. */
  bind(body: DeferredBody<N, I>): void {
    this.body = body;
  }

  get isBound(): boolean {
    return this.body !== undefined;
  }

  async children(node?: N): Promise<N[]> {
    if (!this.body && !(await this.ensure())) return [];
    return this.body ? this.body.getChildren(node) : [];
  }

  item(node: N): I {
    return this.body ? this.body.getTreeItem(node) : this.placeholder();
  }
}

/** Whether a refresh the hub fired should load a body that is not loaded yet. The body
 *  announces a class's migration step being accepted or recorded on every refresh, with
 *  the State Migrations node open or not (#228); that needs the body, but only a project
 *  with a schema lock has anything to announce, so the first save elsewhere loads nothing. */
export function refreshNeedsBody(state: { bound: boolean; hasSchemaLock: boolean }): boolean {
  return !state.bound && state.hasSchemaLock;
}
