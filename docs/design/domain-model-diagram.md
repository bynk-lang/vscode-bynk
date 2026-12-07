# Design: the domain model class diagram (#220)

| | |
|---|---|
| **Status** | Settled (4 December 2026). The maintainer answered every question in section 9 as recommended. Slices are built one PR at a time (section 8). |
| **Issue** | #220. Unblocked by bynk-lang/bynk#3785 (`bynk/typeModel`, closed 30 November). Builds on the diagram engine (`src/diagram/`), the architecture map (`src/architectureMap.ts`), Show Impact (#146, `src/impactView.ts`) and the rename classifier, which already calls `bynk/typeModel` (`src/renameContract.ts:102-115`). Sibling designs: `deployment-diagram.md`, `migration-step.md`. |
| **Pinned toolchain** | bynk v0.902.18 (`package.json` `bynkServerVersion`); minimum server v0.902.18 (`bynkServerMinVersion`, raised in #309). |
| **Verified against** | The compiler source at tag `v0.902.18` (`bynk-lang/bynk`, commit `0b6d78c0`, read-only) and this repository at `8f0ad17`. The live answer of a running server was **not** captured: the example in 2.3 is assembled from the response structs and a compiler test's fixture (see 2.3). |

## 1. Context and goals

The architecture map shows how *units* relate; the component view shows how one unit's *parts* relate; the deployment diagram shows where code *runs*. Nothing shows the **data model**: which records, sums and refined types exist, how they nest, and which of them are at a boundary where changing them has consequences (a wire contract, a locked event or agent, an agent's stored state).

**Bynk: Show Domain Model** draws a UML class diagram of the project's declared types: a box per type, grouped by unit, "has" edges between types, and boundary marks.

**Goals**

- G1. Draw what `bynk/typeModel` says and nothing else. A fact the response lacks is a **finding** for an upstream ask (section 10), never a client-side guess.
- G2. One pure model (`domainModelCore.ts`, no `vscode` import) that the drawing, the filters, the Mermaid export and the cursor entry point all read.
- G3. The same interaction, accessibility and export behaviour as the other diagrams, by reusing the engine, not by copying it.
- G4. Safe by construction: the webview untrusted, every name (which is user source text) reaching the page and the Mermaid text as data.
- G5. Usable on a large project: it opens fast, folded, and never draws a thousand boxes unasked.

**Out of scope**: editing types from the diagram; a diagram of *values* or of the runtime; types of packages the project does not declare (the server does not report them, 2.2); a diff between revisions (the engine has a `diff` mark, but there is no type model at another revision); the web build was out of scope at first, and is served since #327 (question 9).

## 2. What the server provides

### 2.1 The request

`bynk/typeModel`, introduced in **v0.875.0** (the v0.875.0 row of the release notes page `site/src/content/docs/reference/releases/v0-884-5.md:34`, which lists every increment from v0.662.0 to v0.884.5: "exposes the project-wide declared-type graph for tooling"), documented at `site/src/content/docs/reference/tooling/bynk-lsp.md:44`. The pinned minimum (v0.902.18) is above it, so on a desktop server the request always exists.

| Fact | Source |
|---|---|
| Params: `{ textDocument: { uri } }`. Any file of the project will do; the answer is project-wide. | `bynk-lsp/src/type_model_request.rs:6-10` |
| Handler: reads the **committed** analysis round for the file's project; no committed round or no project returns `null`. Nothing is cached server-side, and there is **no refresh push**: the client must re-ask. | `lib.rs:3077-3099`; `bynk-lsp.md:44` ("Served from the committed round and re-issued on demand; no refresh push") |
| Feature detection: the request is registered with an `experimental.typeModel` capability. The extension already tests `experimental?.typeModel === true`. | `lib.rs:6159`; `src/renameContract.ts:102` |
| Cheap enough to re-ask: the rename classifier calls it fresh on every rename, within a 1.5 s budget. | `src/renameContract.ts:105-111` (comment); `src/renameContractPromptCore.ts` |

### 2.2 The response, field by field

`WireTypeModel { types: WireDeclaredType[], units: string[] }` (`bynk-lsp/src/type_model_request.rs:63-67`). `units` is every unit with checker info, sorted; `types` is sorted by `id` (`types.rs:369-371`, `516`).

| Field | Meaning | Source |
|---|---|---|
| `id` | `"<unit>.<Name>"`, unit-qualified (`shop.orders.Order`). The unit is dotted, so an id cannot be split into unit and name by position: use `unit` and `name`. | `types.rs:382` |
| `unit`, `name` | The declaring unit and the type's own name. | `types.rs:496-500` |
| `kind` | One of `"record"`, `"sum"`, `"refined"`, `"alias"`, `"opaque"`. A `T = Int where …` is `refined`; a `T = Int` with no predicate is `alias`; a refined collection is `refined`. **An event is a type here too** (the test finds `shop.orders.CartChanged` in `types`), and from the source it takes kind `"record"` (an event body is a record), with nothing marking it as an event: this is inferred from `types.rs`, not shown by a test assertion. | `types.rs:387-465`; the test, `bynk-lsp/tests/type_model_request.rs` lines 154-160 |
| `fields[]` | For a record: `{ name, type, default }`. `type` is the **text as written** in the unit (`List[Line]`, `Option[Order]`, `Box[Line]`), not an id. `default` is true when the field has an initialiser. | `types.rs:221-231`; `bynk-lsp/src/type_model_request.rs:17-23` |
| `variants[]` | For a sum: `{ name, fields[] }`, each field `{ name, type, default: false }`. A payload-less variant has no fields. | `types.rs:431-450` |
| `refines` | For `refined`, `alias` and `opaque`: `{ base, predicates[] }`. `base` is a base type (`Int`) or, for a refined collection, the collection's text. `predicates` is **one formatted string** (the whole refinement), empty for an alias. | `types.rs:217-219`, `388-465` |
| `references[]` | The ids of project types this type's **record fields and sum payloads** mention: generics unwrapped, a type parameter left out, an alias or `uses` rename resolved to the declaring type, sorted and de-duplicated. A self-reference is present (`Order` has `shop.orders.Order`). | `types.rs:70-140`, `472-494`; test `bynk-lsp/tests/type_model_request.rs:101-108`, `506-525` |
| `boundary.wire` | True when reached (transitively through `references`) from a service handler's types or from **any event the context declares**. | `types.rs:251-282`, `325` |
| `boundary.locked` | `"event"` or `"agent"`, absent otherwise. Reached from a locked event, or from the store of a locked agent. A type reached both ways reports `"event"` only. Lock membership comes from `bynk.schema.lock`. | `types.rs:326-348`; test `bynk-lsp/tests/type_model_request.rs:299-330` |
| `boundary.store[]` | Field ids of the agents whose `store` reaches the type, transitively, sorted: `shop.orders.Cart.order` is *unit.Agent.field*. | `types.rs:284-307`, `328-338`, `349-357` |
| `doc` | The first non-blank line of the declaration's doc comment, if any. | `types.rs:142-149` |
| `loc` | `{ uri, range }` of the type's **name**. | `types.rs:182-199`; `bynk-lsp/src/type_model_request.rs:69-80` |
| `extent` | `{ uri, range }` of the **whole declaration**. | same |

Properties that shape the design:

- **Closure, not direct.** Each boundary flag is a closure over `references`, so a type nested in a wire type is itself `wire` (`Line` inside a wire `Order`). The diagram can say "reaches the boundary" but not *why* (which handler or event) from this answer (finding F5).
- **Dangling and unresolved names.** `references` names a type the project does not declare "as written" (`types.rs:118-122`, `139`): a package type or an unresolved name appears as a bare string that matches no `id`. The client must keep only references that are an `id` in `types`.
- **Silent omission.** A type with no locatable declaration (`types.rs:383-385`, `loc`/`extent` conversion at `bynk-lsp/src/type_model_request.rs:133-134`) is dropped from `types` without a marker, while another type's `references` may still name it. Same filter handles it.
- **Not in the pinned v0.902.18 answer:** the unit's kind, event marker, per-field targets and multiplicity. Newer upstream responses add these fields; the client consumes them when present (2.4). Type parameters and full docs are not used by this view.

### 2.3 A real answer, assembled

The compiler's own test builds this project (`bynk-lsp/tests/type_model_request.rs:39-75`):

```bynk
commons shop.catalog
type Line = { sku: String }
```
```bynk
context shop.orders
uses shop.catalog
type OrderId = String
type Age = Int where Positive
type Box[T] = { value: T }
type State = | Placed(line: Line) | Cancelled
type Token = opaque String
type Order = { id: OrderId, lines: List[Line], next: Option[Order], box: Box[Line] }
event CartChanged = { order: Order }
agent Cart { key id: String  store order: Cell[Order]  … }
```

with `shop.orders.CartChanged` locked. The response, **assembled by hand from the structs above and the values the test asserts, not captured from a server** (types in `id` order, as the server sorts them; three are elided and marked; ranges elided; field order is the struct's; `uri` values are `file://` URIs of the project):

```jsonc
{
  "units": ["shop.catalog", "shop.orders"],
  "types": [
    { "id": "shop.catalog.Line", "unit": "shop.catalog", "name": "Line", "kind": "record",
      "fields": [{ "name": "sku", "type": "String", "default": false }],
      "variants": [], "references": [],
      "boundary": { "wire": true, "locked": "event", "store": ["shop.orders.Cart.order"] },
      "loc": { "uri": "…", "range": "…" }, "extent": { "uri": "…", "range": "…" } },
    { "id": "shop.orders.Age", "kind": "refined", "refines": { "base": "Int", "predicates": ["Positive"] }, "…": "…" },
    // shop.orders.Box (a record) is elided
    { "id": "shop.orders.CartChanged", "kind": "record", "boundary": { "wire": true, "locked": "event", "store": [] }, "…": "…" },
    { "id": "shop.orders.Order", "unit": "shop.orders", "name": "Order", "kind": "record",
      "fields": [
        { "name": "id",    "type": "OrderId",       "default": false },
        { "name": "lines", "type": "List[Line]",    "default": false },
        { "name": "next",  "type": "Option[Order]", "default": false },
        { "name": "box",   "type": "Box[Line]",     "default": false } ],
      "variants": [],
      "references": ["shop.catalog.Line", "shop.orders.Box", "shop.orders.Order", "shop.orders.OrderId"],
      "boundary": { "wire": true, "locked": "event", "store": ["shop.orders.Cart.order"] }, "…": "…" },
    // shop.orders.OrderId (an alias) is elided
    { "id": "shop.orders.State", "kind": "sum",
      "variants": [{ "name": "Placed", "fields": [{ "name": "line", "type": "Line", "default": false }] },
                   { "name": "Cancelled", "fields": [] }],
      "references": ["shop.catalog.Line"], "…": "…" },
    // shop.orders.Token (opaque) is elided
  ]
}
```

What the example shows that the issue's sketch does not assume: `Order` reaches `Line` through `lines`, through `box`, **and** is `store`-marked only because `Cart.order` holds it; the `references` array does not say which field produced which edge or its multiplicity; `CartChanged` looks like any record. `Line` is `store`-marked and `locked: "event"` purely by closure.

### 2.4 Mapping the issue to the answer

| #220 asks for | Server provides | Gap |
|---|---|---|
| Records with fields and types, defaulted marked | `fields[].type`, `.default` | none |
| Sums with variants as nested compartments | `variants[].fields[]` | none |
| Refined types: base and predicates | `refines.base`, `.predicates` (one string) | predicates not separable (F4) |
| Aliases | `kind: "alias"`, `refines.base` | none |
| Opaque types | `kind: "opaque"` (not in the issue) | draw them (question 3) |
| Group by unit, collapsing | `unit`, `units`, optional `unitKinds` | older answers have no kind; the unit stays unlabelled |
| "has" edge per field, multiplicity `0..*`, `0..1` | optional `fields[].targets[]` with resolved ids and multiplicity; `references[]` remains the fallback | older answers keep one unlabelled edge per type reference |
| "variant of" edge | variants are inside the sum | not an edge in the model (question 2) |
| Marks wire / locked / stored | `boundary.wire`, `.locked`, `.store`; optional `event: true` distinguishes events | no "why" (F5) |
| Neighbourhood of the type under the cursor, n hops | `extent`, `loc`, `references` | client-side graph walk; **referenced-by** is an inversion of `references`, done in the core |
| Click opens the declaration; Show Impact | `loc` | none |
| "Older servers: needs a newer bynk" | capability `experimental.typeModel` | reduced to a defensive check (4.7) |

## 3. Options at a glance

| Decision | Choice | Why |
|---|---|---|
| Drawing engine | The structure IR and ELK layout, extended with type node kinds and a `has` edge; **not** Mermaid in the page | Unit grouping with collapse, compartments, muted neighbours, interaction, export and toolbar already exist there (4.1). Question 1. |
| Edges | Per-field targets and multiplicity when supplied; legacy `references` otherwise | The server resolves aliases and generic arguments; the client does not parse type text (4.2). |
| Boundary marks | A word and a glyph in the box header, per mark, plus a legend; colour is secondary | Never colour alone (issue); keeps the SVG export legible in monochrome (4.3). |
| Default view | Units folded; opening the command from a type shows its 1-hop neighbourhood | A large project must not open as one hairball (4.6). Question 5. |
| Refresh | Re-ask on open, on an explicit Refresh and, debounced, after the committed round changes; drop stale responses | The request is cheap and read-only; no push exists (4.5). Question 6. |
| Mermaid | `classDiagram` with generated ids, escaped labels | The same posture as the deployment exporter (4.4). |

## 4. The design

### 4.1 The model and the drawing

**Model.** A pure `src/domainModelCore.ts`:

```
parseTypeModel(raw: unknown): DomainModel | { error }      // lenient, validating
DomainModel { types: Map<id, DomainType>, units: string[], unitKinds: Map, edges: Edge[] }
DomainType { id, unit, name, kind, event, fields[], variants[], refines?, boundary, doc?, loc, extent }
Edge { from: id, to: id, label? }                           // per-field targets when present; references[] otherwise
inverse(model): Map<id, id[]>                               // "referenced by"
neighbourhood(model, id, hops, direction)                   // both directions by default
filter(model, { units, boundaryOnly, focus })               // pure; returns a sub-model
```

`parseTypeModel` rejects a response whose shape is wrong (a missing `types`, an unknown `kind` is **kept** as `other` and drawn as a plain box, so a new compiler kind does not break the view), bounds string lengths for display, and drops references that are not an `id`. Optional unit kinds, event flags, and field targets are consumed only when present; older answers continue to use their type-level references. It is the one place the unit/name split relies on the explicit fields, never on `id`.

**Drawing options**

| Option | For | Against |
|---|---|---|
| **A. The structure IR and ELK layout** (`diagram/structure`: `StructNode` with `children`, `items`, `muted`, `expandable`; `layout.ts`; `draw.ts`) | A unit as an expandable parent of its types is exactly the architecture map's unit-with-members (`architecture.ts`). Fields and variants are compartment `items`, already drawn and focusable. `muted` draws the neighbours outside a focus. Toolbar, export, viewport, interact and the host messages come with it. | `StructNodeKind` is about code (`context`, `agent`, …): add `record`, `sum`, `refined`, `alias`, `opaque`. `StructItem.role` has `operation`/`attribute` only: variants need a third role or a nested child node. A new edge kind `has`. |
| B. A sibling `diagram/domain/` IR and layout, sharing the engine's lower layers (as `deployment/` does) | A vocabulary that fits UML exactly; no change to the structure kinds. | A second layout file and a second draw module for what is, structurally, boxes with compartments inside groups. |
| C. Mermaid `classDiagram` rendered in the page | Least code. | The engine replaced Mermaid for the maps; no theme, no click-to-source, no keyboard (the deployment design rejected the same option). Mermaid stays an *export*. |

**Recommendation: A.** The deployment diagram took B because a Worker and its artefact chips are not code; a class box with compartments, grouped by unit, is what the structure IR already is. The model in this section is the stable interface either way, so the choice is reversible (question 1).

**Node anatomy (A).** A UML class box: stereotype line (`«record»`, `«event»`, `«sum»`, `«refined»`, `«alias»`, `«opaque»`), name, then compartments as `items`:

- **Record:** one line per field, `name: Type`, a defaulted field marked `= …`. The text is the server's `type`, verbatim; when `targets` is present the outgoing edge also names the field and its multiplicity.
- **Sum:** one line per variant, `Placed(line: Line)`; a payload-less variant is `Cancelled`. "Nested compartments" in the issue: the variant line is the compartment, its payload in the line. If a variant needs its own compartment (many payload fields), the IR gains a `variant` role that draws a sub-box (slice 2 decides, as a rendering detail with the layout in hand).
- **Refined, alias, opaque:** one line `base` and, for refined and opaque, the predicate text (`Int where Positive`). The server's `predicates` string is shown as is.
- **Marks** (4.3) sit in the header.

The `doc` line is the node's tooltip. `StructNode.stereotype`, `detail` and `items` carry the above; the only IR additions are the five kinds, the `has` edge kind and a `marks` list on the node (so the drawing and the Mermaid exporter read the same fact).

**Units.** Each unit is a top-level expandable `StructNode`, folded by default, with `detail` "5 types · 2 on the wire" (the map's `summary` pattern, `architecture.ts:72`). Expanding a unit nests its types. Newer answers provide `unitKinds` for «context»/«commons»/«adapter» stereotypes; without it, the node remains unlabelled.

**Layout.** The engine's ELK `layered`, direction DOWN (class diagrams read top-down), `INCLUDE_CHILDREN`, orthogonal routing, the shared `vendor-elk` bundle and the stable `elk.randomSeed` the other diagrams use. Cross-unit edges between folded units collapse to one edge with a count (4.6).

### 4.2 Edges and multiplicity

The issue wants "has" edges with `0..*` and `0..1`. Newer answers provide resolved targets and multiplicities on record fields and variant payload fields. Each target draws its own edge, labelled with the field and its multiplicity (`many`/`set` → `0..*`, `option` → `0..1`, `one` → `1`; map keys and values are distinguished). Generic arguments retain the server's `argOf` hint. No type syntax is parsed on the client.

For older answers without `targets`, the client keeps the existing behaviour: one unlabelled edge per type-level `references` entry. Cross-unit edges between folded unit groups are still aggregated and counted; expanding both units reveals field-level edges.

A sum's variant payload produces the sum's `references`, so a `Placed(line: Line)` yields `State → Line`. The issue's "variant of" edge (variant to its sum) is containment in the compartment model and is not drawn as an edge (question 2).

### 4.3 Boundary marks

Three marks, each a **word**, a **glyph** and a place, so none depends on colour:

| Mark | Server field | Header text | Glyph (SVG shape) |
|---|---|---|---|
| wire | `boundary.wire` | `wire` | a small plug glyph |
| locked | `boundary.locked` | `locked: event` or `locked: agent` | a padlock glyph |
| stored | `boundary.store.length > 0` | `stored` (tooltip lists the `Agent.field` names) | a cylinder glyph |

A legend in the toolbar area explains the three. The diagram shows each mark as a shape as well as a word and a heavier outline. Colour is added from theme variables (`--vscode-charts-*`, never a fixed hue) and carries nothing the word does not. The accessible name of a box lists them: "Order, record, 4 fields, wire, locked by event, stored in Cart.order". Because each flag is a closure (2.2), the tooltip says "reaches the boundary through what it contains" rather than "is on the wire"; to say *why* is F5.

The marks also drive two filters: **Boundary types only** shows types with any mark, and a mark chip in the legend toggles that mark.

### 4.4 Interaction and export

- **Click or Enter** on a type reveals `loc` (the name); on a compartment line it reveals the same declaration, since the response has no per-field range (F6). The host's `reveal` message and `allowedPageUri` check are the existing ones. A type whose `loc.uri` is outside the workspace, or whose scheme is not `file:`, stays drawn and is not clickable.
- **Show Impact** (#146): the box's action opens `bynk.showImpact` with `(uri, position)` taken from `loc` (the command accepts both: `src/impactView.ts:300`). It is a host-side command, reached through the page's message `{ type: "showImpact", id }`, where the host looks the `id` up in **its own** model and ignores one it does not hold.
- **Keyboard**: the engine's roving tabindex, arrows, Home/End, Enter and Space (`interact.ts`), unchanged. Expand and collapse a unit with Space on its header, as the map does. Additional keys: `F` focuses the neighbourhood of the focused type (the "n hops" filter), `Esc` leaves it.
- **Hover** marks the source range in the editor (the shared `highlight`).
- **Copy as Mermaid** (built in slice 4, `structure/domainMermaid.ts`): a pure `domainMermaid(model, isOpen)` emitting a `classDiagram`. **Checked against Mermaid 11.4.1's own parser** (not a repository dependency; the repeatable steps are in `test/suite/domainMermaid.unit.test.ts`), and `test/fixtures/domain-model.mmd` is the golden. What the check settled, against the plan this bullet first held:
  - **Ids** are generated (`c0`, `c1`, …), never taken from a name. The visible name is the class **label** (`class c0["shop.orders.Order"] { … }`), which parses.
  - **Kind and marks** go in **one combined annotation** (`<<record · wire · locked: event · stored>>`, which parses, colon included); extra annotation lines are not written.
  - **Units**: a `namespace` block parses but takes an identifier, so a unit would be drawn as `n0`. There are **no namespaces**: the label is the qualified id (`shop.orders.Order`), which also tells two types of one name apart.
  - **Members** are not quoted strings, and the flowchart escaper does not cover them, so `classText` is its own: it replaces `{ } < > ~ * $ %` with look-alikes (`｛ ｝ ‹ › ～ ∗ ＄ ％`), a label or annotation also `"`, puts a zero-width space before a leading `+ - #`, makes one line of any text and clips by code point. Brackets, parentheses, colons, commas, quotes and semicolons parse as they are in a member and are left alone. A `{` or `}` ends the block, `<` or `>` reads as HTML, and Mermaid shows `~` as a generic.
  - **Edges** are `c0 --> c1` (association); newer payloads add a field and multiplicity label after `:`. Labels pass through `classText`.
  - The export includes only the **visible** (filtered, open-unit) types, so a screenshot and its text agree; with none open it writes one class that says so.
  - **Tests**: the golden, the structure the parser needs (one generated id per class, one annotation, one member per line, nothing a name holds starts a statement) over a model of hostile names (`"><img …>`, a newline then `class Evil`, `x }`, `{ y }`, `List~int~`, a trailing `*` and `$`, a leading `+ - #`, `%%`, `<<interface>>`, a line separator, an emoji run), and `classText` cases. The hostile model and the real one both parsed in Mermaid 11.4.1.
- **Save as SVG / PNG**: `exportSvg` and `svgToPngBase64` with a new `DOMAIN_EXPORT: ExportKind` (`export.ts:77-84` pattern: `className: "bynk-diagram bynk-struct"`, `drawingType: "domain"`). The theme variables are resolved and the stylesheet inlined, as the others do.
- **Filters** (toolbar, in the toolbar's `aria-pressed` style): by unit (a multi-select list), boundary types only, and neighbourhood of the selected type with a 1/2/3 hops control and a direction (references, referenced-by, both). A filter changes the IR the core builds; the drawing is re-laid-out, never CSS-hidden, so the export matches.

### 4.5 Entry points, freshness and the host

- **Commands:** `bynk.showDomainModel` ("Bynk: Show Domain Model") in the `Bynk` category, from the palette, the editor context menu of a `.bynk` file (focused on the type under the cursor, found by `extent` containing the position), the architecture map's title bar, and the Project view. With a cursor inside a type the view opens as that type's 1-hop neighbourhood, with a **Show all** button; elsewhere it opens whole, folded.
- **One panel**, reused, like the other diagrams. The request goes through the existing client and the hub's cache with `fresh: true` where freshness matters (`renameContract.ts:111` pattern).
- **Refresh.** The model is read-only and cheap (2.1), so unlike the deployment plan it can follow edits. The host re-asks on a debounced change of the committed analysis (the same trigger the architecture map's `LivePanel` uses) and on **Refresh**. A response older than the latest request is dropped. The view keeps the user's expanded units, filters and focus across a refresh by `id`; an id that no longer exists is dropped from the focus with a note. `null` (no committed round yet) shows "The project has not been analysed yet" and retries on the next round.
- **Honesty about the round.** The answer is the last *committed* round, so while the file has parse errors it may lag the buffer. The view shows the last good model with a banner when the project currently has errors, rather than drawing a half-answer.

### 4.6 Performance on a large project

The cost is in layout and in the page, not in the request. The server walks every unit once, parses each file of a unit once to locate declarations (`types.rs:153-211`), and does a closure per boundary root; the answer is proportional to the number of declarations.

- **Fold by default.** Units open folded: the layout input is one node per unit plus cross-unit edges **aggregated** into one edge with a count. A project with 40 units and 800 types lays out 40 nodes at first paint.
- **Expand on demand**, and lay out only visible nodes (hidden children are not in the ELK graph). Each expansion re-runs layout on the visible set, so the cost grows with what the reader chose to open.
- **A soft cap.** If an expansion would put more than a threshold of type nodes on screen, the page asks ("Draw 312 types?", with "Show boundary types only" and "Focus on one type" as alternatives) instead of drawing. The threshold is a constant picked in slice 2 from a measurement on a generated project (hundreds of types, as the deployment design plans for hundreds of Workers), not a number to decide on paper here. **Measured in slice 2** (Node, ELK `layered`, top to bottom, a dense generated graph of three references per type, with the unit boxes open): 150 types took about 2 s, 300 about 4 s, 500 about 5 s, 1000 about 14 s. The cap was therefore 150 (`TYPE_CAP`), a few seconds at worst.

  **Re-measured in #327** against the pinned `bynk-lsp` (v0.902.18) with `scripts/measure-domain-cap.mjs` (generated commons of 12 records of four fields, three references a type, every unit open; Node, ELK `layered`, fixed-width text, 4 cores). Request: the first answer after opening a file took 0.4 s at 100 to 300 types and 0.6 s at 600 (analysis, not the request), a repeat request 4 to 9 ms to 300 types, 17 ms at 600, 28 ms at 1000. Layout: 0.4 s at 100 and 150 types, 0.6 s at 300, 1.0 s at 600, 1.6 s at 1000. That is several times quicker than the slice 2 figures (a faster ELK and smaller boxes), and it still blocks the page's thread, so the cap is raised to 300 (`TYPE_CAP`): by the slice 2 figures that is the 4 s worst case, by these about half a second. Browser painting of the SVG is extra and was not measured here.
- **Bound the text.** Compartment lines are clipped with an ellipsis (a click opens the declaration, which has the rest); a type with more than a bounded number of fields shows the first N and "… and M more"; `doc` is already one line.
- **Layout is async but not off-thread.** `layoutStructure` awaits ELK's promise, but the engine creates ELK without a worker (`structure/layout.ts`), so a long layout blocks the page while it runs. That is why the cap matters. A layout that a newer request has superseded is dropped (the live view's render queue keeps the latest).
- **Cheap neighbourhood.** The inverse index is built once per model (`O(edges)`), so a focus change is a breadth-first walk, not a re-parse.

### 4.7 The missing server, and the web build

- Desktop: the server is at least v0.902.18, so the request exists. The command still checks `experimental.typeModel === true` and, if it is not, shows "Show Domain Model needs a newer `bynk` (the type model arrived in v0.875.0)" with the existing update prompt. This is the issue's "Older servers" bullet, now a guard and not a design.
- A request that errors shows the error text in the page's banner (as text, not HTML) and a Retry.
- Web build: the browser worker has no `bynk/typeModel` request handler, so the command remains hidden by `!isWeb` until it does. **Checked in #327 against v0.902.18:** the web server answers by calling the wasm module's exports (`bynk_analyze`, `bynk_complete`, `bynk_hover`, `bynk_reference` and so on, plus their `_project` forms), and none of them yields a type model; the module's text does not mention it either (`node scripts/check-wasm-type-model.mjs`). The command stayed hidden on the web until v0.909.1, whose module exports `bynk_type_model_project` (bynk-lang/bynk#5088): the wasm server answers `bynk/typeModel` from it (`src/web/server.ts`, `src/web/typeModelCore.ts`), the web panel is `src/web/domainModelWeb.ts`, and a module without the export answers MethodNotFound, which the page reads as "needs a newer bynk". The module names files by project-relative path; the worker puts the editor's URIs back. Not served on a desktop virtual folder: the command there routes through `registerLocalCommand`, and a second panel host would need the lazy wasm bundle's client. `domainModelCore.ts` stays free of Node and `vscode` so that a web build is cheap later.

## 5. Accessibility

- The drawing inherits the engine's: every element has `data-bynk-ref` and `data-bynk-focusable` where it opens source, a roving tabindex, arrow keys, and an `aria-label` built from the node's description (`structure/draw.ts:34`, `71`, `220`).
- A box's label is a full sentence: kind, name, unit, counts, and each mark in words (4.3). Expandable units carry `aria-expanded` (`draw.ts:195`).
- **No colour-only signals**: marks are word plus glyph plus text in the accessible name; a defaulted field is `= …` text; a muted neighbour is also labelled "outside the focus" in its name; focus is the engine's outline, not a hue.
- **A non-visual equivalent.** A diagram of 40 boxes is hard to read by ear. The page offers **Show as list**: a nested, plain HTML list (units, types, fields, "references X, Y", marks), built from the same model with `textContent`, the structure the other diagrams' descriptions use where they have one. Question 10 asks whether this is in scope for slice 2 or a follow-up; I recommend it in slice 4, because the list is cheap from the core and is also the fallback for a very large project.
- Honour `prefers-reduced-motion` (no animated layout transitions), high-contrast themes (the engine's CSS variables), and 200% zoom (the viewport's fit and pan).
- The filter controls are native `button`, `select` and checkbox elements with labels; hop count is a `select`, not a custom slider.

## 6. Security

- The page is built by `renderWebviewHtml` with the shared strict CSP (`default-src 'none'`, nonce-gated scripts, `img-src` for the webview and `data:`, no remote resources, `src/webviewHost.ts:121-165`). **No loosening**; no inline handlers.
- **Every name is untrusted source text**: type, field, variant, unit, doc and predicate strings are whatever the author typed (and an unresolved reference may be a package type's name, 2.2). They reach the DOM only through `svg.ts`'s text nodes (`textContent`), tooltips as text, and the list view as `textContent`. A test names a type `"><img src=x onerror=alert(1)>` (not legal Bynk, so the test builds the model directly) and walks parse, model, draw, list and export.
- **Where state lives.** The **page** owns presentation only: which units are expanded, the legend toggles, the filters and the focus, applied to the model it was sent, with layout re-run page-side. The **host** owns the model, the request, the editor and the clipboard. So a filter or an expansion sends **no message**; only the messages below cross, and each has a guard in a `…Core.ts` module with tests for the malformed and hostile cases.
- **Messages from the page** are checked before acting:

  | Message | Check |
  |---|---|
  | `reveal` and `highlight` | the shared messages, as the architecture map sends them: a location the page was sent, checked by `allowedPageUri` (a local file or a workspace folder's scheme). (Slice 2 kept these; an id the host looked up needs the host to read the type model too.) |
  | `showImpact { uri, position }` | `showImpactMessage` (a string URI up to 4096 characters, a position of two non-negative integers; extra fields dropped) **and** `allowedPageUri`; then the host runs `bynk.showImpact` itself. The page cannot name another command or a flag. |
  | `refresh {}` | no payload; at most one request in flight. |
  | `copyText`, `saveFile`, `pageError` | the existing guards (`isCopyText`, `isSaveFile`, `isPageError`). |

  Neighbourhood `direction`, the unit filter, boundary-only, mark chips, hops and expand or collapse are page state (above) and cross no boundary. Where one is persisted (a remembered filter in workspace state, or restored after a refresh), it is validated on read: `direction` is one of `refs`, `referencedBy`, `both`; `hops` an integer 1 to 3; a unit name must equal a unit in the current model (an unknown one is dropped); a boolean is `typeof` checked. The page cannot name a command or a flag. An `extent` or `loc` with a scheme other than `file:` keeps its type in the model and the drawing but makes it unclickable (`parseTypeModel` clears the location); the client never drops a type silently, which is what F7 reports the server does.
- **Mermaid and export**: ids generated, labels escaped (4.4); the SVG export is the drawing's own markup with variables resolved, so it contains no script. Copied text carries type names and doc lines, which can be sensitive in a private repository: the same note as any pasted diagram, and no secrets exist in this model.
- **Response size**: `parseTypeModel` caps the number of types and the length of every string it keeps, and reports "showing N of M types" rather than failing.
- The request reads, never writes. The view runs no process and edits no file.

## 7. Testing

Following `deployment-diagram.md` section 6:

- **Pure logic** in `test/suite/domainModelCore.unit.test.ts`: `parseTypeModel` (full, empty, unknown `kind`, a missing field, a reference to a non-id, a type dropped by the server but still referenced, a self-reference, a mutual cycle), `inverse`, `neighbourhood` (1, 2, 3 hops; each direction; a cycle terminates), `filter` (by unit, boundary only, focus), mark derivation (`locked: "event"` beats `agent`; `store` field ids to `Agent.field` text), the message guards, and the Mermaid exporter (golden output, plus hostile names: quotes, `#`, `|`, `;`, newlines, a long name, an emoji across the clip boundary).
- **The issue's hand-built model** (the issue asks for "unit tests over a hand-built model"): the section 2.3 example as a fixture, plus one with a sum with payloads, a refined collection, an opaque type and a locked-agent type, so every kind and every mark is exercised.
- **Fixtures from the compiler.** The 2.3 fixture is hand-assembled; slice 1 replaces it, as the repository's review guideline requires of fixtures that copy compiler output, with a **captured** answer from the pinned server on the compiler test's project (`npm run fetch:toolchain`, `BYNK_TEST_BIN_DIR`), and a contract test that fails if the pinned server's key set changes.
- **Drawing.** The engine's existing headless-measurement approach: node counts, folded and expanded, that marks appear as text, that every focusable element carries a `data-bynk-ref`, and that two layouts of the same model are identical (stable seed).
- **Integration** against the fake `bynk` fixture: a server without the capability, a `null` answer, a failing request, a very large answer (the cap).
- **Large project.** A generated model (hundreds of types, tens of units) checks the first-paint node count and that layout completes within a budget set from the slice 2 measurement.
- **Web build:** a test importing `domainModelCore.ts` under the web tsconfig, to keep it Node-free.
- CHANGELOG line and README entry per user-visible slice.

## 8. Slices

Each slice is one PR, with its own tests.

### Slice 1: model core and contract (S)

`domainModelCore.ts` (parse, graph, inverse, neighbourhood, filters, marks, guards), fixtures, the captured-answer contract test, the capability check helper shared with the rename classifier. No UI, no command.

*Acceptance*: an answer from the pinned server parses; unknown kinds and non-id references are tolerated; `neighbourhood` and `filter` are correct on cycles; nothing imports `vscode`.

### Slice 2: static render (L)

The structure IR additions (five kinds, `has`, marks), the builder `DomainModel` to `StructDiagram`, unit folding and aggregated cross-unit edges, the host command and panel, the page, the legend, the soft cap, the "needs a newer `bynk`" guard, the banner for errors and `null`. Open from the palette, whole and folded.

*Acceptance*: the 2.3 project draws as two folded units that expand to the boxes of 2.3; a defaulted field and a refined type read correctly; marks appear as text; an `<img onerror>` name stays text; a generated 500-type project paints its first frame as folded units within the measured budget.

### Slice 3: filters, marks and the cursor entry (M)

By unit, boundary only, mark chips, neighbourhood with hops and direction, "from the type under the cursor" in the editor and context menus, retaining the view across a refresh, the debounced live refresh and the stale-response rule.

*Acceptance*: the neighbourhood matches the core's tests; a refresh keeps expansion and focus; a deleted focus type falls back with a note.

### Slice 4: interaction, export, accessibility (M)

Click and keyboard (engine), Show Impact, hover mark, Copy as Mermaid (`classDiagram`), Save as SVG/PNG with `DOMAIN_EXPORT`, **Show as list**, the accessible names and `prefers-reduced-motion` pass.

*Acceptance*: every box is reachable by keyboard and opens its declaration; Show Impact opens for the right `(uri, position)`; the Mermaid golden and hostile-name tests pass; the exported SVG has no script and no unresolved variables; the list view is a faithful rendering of the same model.

### Slice 5: optional type-model metadata (S)

Support for per-field targets, event flags and unit kinds is implemented. The fields are optional, preserving the existing behaviour for older servers. Upstream PRs bynk-lang/bynk#5066 and bynk-lang/bynk#5072 are merged; the current pinned v0.902.18 release does not yet include their response additions, so the new wire shape is covered with hand-built tests pending a tagged server release.

**Later additions (#327, bynk v0.908.10, in the v0.909.1 pin):** field and variant ranges (a click on a compartment line opens that line), inline field refinements (`where`, one predicate per entry), `refines.targets` for a refined collection (an `elements` edge), `typeParams` (a generic type is named `Box[T]`, bounds after a colon), `external` (package, unit and unresolved names) `omitted` (a count on the page), and `wireRoots` / `lockedBy` (why a type is at the boundary: said in the box's tooltip and the list view; the accessible name keeps its short form). Each is read where present (`domainModelCore.ts`). The Mermaid copy keeps the full id and does not show type parameters. The golden fixture, `test/fixtures/type-model.json`, already equals the pinned server's answer for its project, so it did not change; it holds no `where`, `external` or `omitted`, so those are tested on hand-built answers shaped as `bynk-ide`'s `type_model_wire.rs` writes them.

The soft cap: #336 raised it from 150 to 300 from a measurement (`scripts/measure-domain-cap.mjs`).

## 9. Open questions for the maintainer

**Decided 4 December 2026: all as recommended** (questions 1 to 12). The questions stay below for the record.

1. **Drawing: the structure IR, or a sibling IR?** (a) Extend the structure IR and ELK layout with type kinds (class boxes with compartments inside collapsible unit groups). (b) A sibling `diagram/domain/` sharing the engine's lower layers, as the deployment diagram did. (c) Mermaid in the page. **Recommend (a)**: unit grouping with collapse, compartments, muted neighbours and the shared toolbar already exist; (c) loses interaction and theming.
2. **"Variant of".** The issue lists it as an edge; the response nests variants in the sum. (a) Draw variants as compartment lines (containment, no edge). (b) Draw each variant as its own sub-box with a visible "variant of" edge to its sum. **Recommend (a)**, with a sub-box only for a variant with many payload fields (4.1).
3. **Opaque types and events.** The response includes `opaque` types (not in the issue) and events as `record` types. (a) Draw opaque types as boxes with `«opaque»`; draw events like records until F2. (b) Omit opaque types. **Recommend (a).**
4. **Edges and multiplicity.** (a) Ship unlabelled type-to-type `has` edges now and add multiplicity when the server gives per-field targets (F1). (b) Derive multiplicity from field text on the client now, accepting wrong results for aliases and renames. (c) Hold the whole feature until F1 ships. **Recommend (a)**: the box already says `List[Line]`, (b) can silently mislead, (c) delays a useful view for a refinement.
5. **Default scope.** (a) Open whole but with units folded; from the cursor, a 1-hop neighbourhood. (b) Always open whole and expanded. (c) Always the focused neighbourhood. **Recommend (a)** (4.6).
6. **Refresh.** (a) Re-ask on open, on Refresh and debounced on the committed round, keeping view state. (b) On open and Refresh only. **Recommend (a)**; the request is read-only and cheap, and the rename classifier already calls it per rename.
7. **The unit's kind.** The response has none. (a) Wait for an upstream field (F3) and draw units without a stereotype meanwhile. (b) Join with `bynk/architectureModel` by unit name now. **Recommend (a).**
8. **UML detail.** Edge style for "has": (a) a plain open arrow, "association"; (b) an aggregation diamond (`o--`). The server knows nothing about ownership, so a diamond would assert more than it says. **Recommend (a).**
9. **Web build.** (a) Not offered on web until the WASM server is shown to serve `bynk/typeModel`. (b) Offer it if the WASM server does. **Done as (b) in #327**: v0.909.1's module serves it.
10. **Show as list.** (a) A non-visual list view in slice 4 (cheap from the core, the large-project fallback). (b) A follow-up. (c) Rely on the Project view and Documentation view for non-visual access. **Recommend (a).**
11. **Naming and placement.** "Show Domain Model" per the issue, in the `Bynk` category, with a type-scoped variant from the editor context menu and a link from the architecture map's title bar. The toolbar link is implemented.
12. **Soft cap.** Prompt above a node-count threshold chosen from the slice 2 measurement, rather than a fixed number now. OK?

## 10. Upstream findings and resolution

These findings were recorded against v0.902.18. F1–F8 were subsequently implemented upstream in bynk-lang/bynk#5066 and bynk-lang/bynk#5072. This follow-up consumes F1–F3; the other additions remain outside the diagram's scope. F9 is still conditional and is not blocking.

- **F1. Per-field targets and multiplicity.** `references` is type-level, sorted and de-duplicated; `fields[].type` is text as written. Ask: each field (and each variant payload field) carries the resolved ids it mentions and a multiplicity (`one`, `option`, `many`, plus a map or set marker), computed by the checker from `TypeRef` (`types.rs:70-110` already walks it). This turns the diagram's "has" edge into the issue's labelled edge with no client guessing.
- **F2. Mark events.** An event is a `kind: "record"` type that cannot be told from a record (`types.rs:151-211`, `201-205`). Ask: `kind: "event"` or `isEvent: true`.
- **F3. The unit's kind.** `units` is names only. Ask: `units: [{ name, kind: "commons" | "context" | "adapter" }]` (or a parallel field), so the diagram can label groups as the architecture map does.
- **F4. Predicates as a list.** `refines.predicates` is a one-element array holding the whole formatted refinement (`predicate_strings`, `types.rs:217-219`). Ask: one entry per predicate if the diagram is to list them.
- **F5. Why a type is at the boundary.** The flags are closures (`types.rs:315-357`). Ask: for `wire`, the root (a handler or an event) that first reaches the type, so a tooltip can say "reached from `CartChanged`" and Show Impact can start from it.
- **F6. Per-field source ranges.** Only the type's name and whole declaration are located; a field line cannot reveal its own declaration. Ask: `loc` on fields and variants.
- **F7. Refined collections and unresolved names.** (a) A refined collection's element types (`type Lines = List[Line] where …`) feed no `references` (`types.rs:478-492` covers records and sums only), so the dependency is invisible. (b) A name the project does not declare is returned as written in `references`, not distinguishable from an id (`types.rs:118-122`); and a type dropped for want of a location is silently absent (`bynk-lsp/src/type_model_request.rs:91-134`). Ask: include the refined collection's element references; mark or omit external references; report omitted types in the answer.
- **F8. Type parameters.** `Box[T]` has `name: "Box"` and no parameter list. Ask: `typeParams: string[]`, so a generic type can draw as `Box<T>`.
- **F9. A change push.** The request has no refresh notification (`bynk-lsp.md:44`). Not blocking: the client re-asks on the committed round. Worth asking only if re-asking proves costly on very large projects.

## Appendix: sources read

`bynk-lang/bynk` at `v0.902.18` (`0b6d78c0`), bynk-lang/bynk#5066 and bynk-lang/bynk#5072, and the current type-model request source; `bynk-lsp/src/type_model_request.rs`, `bynk-lsp/src/lib.rs`, `bynk-ide/src/types.rs`, `bynk-lsp/tests/type_model_request.rs`, and the Bynk LSP documentation. This repository at `8f0ad17`: `docs/design/deployment-diagram.md`, `docs/design/migration-step.md`, `src/diagram/` (`interact.ts`, `export.ts`, `toolbar.ts`, `structure/ir.ts`, `structure/architecture.ts`, `structure/draw.ts`, `deployment/mermaid.ts`), `src/webviewHost.ts`, `src/diagramHost.ts`, `src/renameContract.ts`, `src/impactView.ts`, `package.json`.

The relevant upstream issues and PRs were read, but no server was run, so 2.3 remains assembled rather than captured.
