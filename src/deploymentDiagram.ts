// #265 (slice 2 of #219): "Bynk: Show Deployment Diagram" — a UML deployment
// view of what `bynk deploy` would create in one environment: Workers as nodes
// with their contexts, bindings and triggers, the service and queue edges
// between them, and the upload order.
//
// The plan is expensive and not read-only (it builds, may run Wrangler, and
// writes `bynk.schema.lock`), so it runs only when asked: the command, or the
// page's Refresh. It goes through `runPlanReadOnly`, which serialises plans with
// reverts and deploys and puts a committed lock back byte for byte. A workspace
// that is not trusted gets a message and nothing runs. The page is untrusted:
// it can post `refresh` and `error` and nothing else (`pageAction`).
//
// #266 (slice 3): the first paint is the "not planned yet" skeleton of the groups
// and the ledger, posted before the plan starts and kept (with a "Plan…" button,
// which posts the same `refresh`) if the plan is cancelled or fails. A plan's
// drawing carries the ledger's drift. The overlay is live: a change to
// `bynk.deploy.lock`, or the language server catching up, recomputes it with NO
// plan; a source edit only marks the plan stale. Nothing here plans but the
// command and `refresh`.

import * as vscode from "vscode";

import { BynkNotFoundError, findProjectRoot } from "./cli";
import { requestDriftRows } from "./contractDiff";
import { pickEnvironment } from "./deploy";
import { deployArgs, lockEnvironments, planOutcomeKeepingPlan, validEnvironmentName } from "./deployPlan";
import { isPlanLockEvent, runPlanReadOnly } from "./deployReadiness";
import {
  failedPayload,
  knownFrom,
  pageAction,
  pageErrorLine,
  payloadForOutcome,
  planningPayload,
  RefreshGate,
  untrustedPayload,
  type DeploymentPayload,
} from "./deploymentDiagramCore";
import { chooseEnvironment, environmentChoices, pageMayAct, revealTable } from "./deploymentRevealCore";
import { requestArchitectureModel } from "./architectureMap";
import { diagramMessages } from "./diagramHost";
import type { ArchLoc, ArchModel } from "./webview/architectureTypes";
import { isStale, isWithin, marksStale, OverlayFeed, withOverlay } from "./deploymentOverlayCore";
import {
  mergeFacets,
  sizeTrendFacets,
  revertibleWorkers,
  revertPresetFor,
  type OverlayProvider,
  VERSIONS_NEED_CREDENTIALS,
  versionsFromRevertPlan,
  type VersionsNote,
} from "./deploymentFacetsCore";
import { onDidChangeWorkerSizes, recordPlanSizes, sizesFor } from "./workerSizes";
import type { Facets } from "./deploymentCore";
import { revertArgs, revertOutcome, type RevertPlan } from "./revertCore";
import type { ViewRefresh } from "./viewRefresh";
import { allowLocalWork, registerLocalCommand } from "./virtualWorkspace";
import type { LanguageClient } from "vscode-languageclient/node";
import { allowedPageUri, getNonce, renderWebviewHtml, revealLocation } from "./webviewHost";
import { readWorkerGroups } from "./workerGroupsStore";
import type { DeploymentUpdate } from "./webview/deploymentTypes";

const VIEW_TYPE = "bynkDeploymentDiagram";
/** The workspace's last environment (#267): a name, checked again when read. */
const LAST_ENV_KEY = "bynk.deploymentDiagram.environment";
const TRUST_MESSAGE =
  "Bynk: trust this workspace first. Show Deployment Diagram compiles and bundles your project, so it does not run in a restricted workspace.";

/** A file-watcher event this soon after the editor saved the same file is that save's
 *  echo, already counted (`ViewRefresh` makes the same call). */
const SAVE_ECHO_MS = 2000;

/** How long a burst of ledger or language-server changes settles before the
 *  overlay is recomputed (and, if it changed, drawn once). */
const OVERLAY_DEBOUNCE_MS = 300;

/** What the test seam reports of each post: the shape, never the content. */
interface PostSummary {
  planning: boolean;
  planned: boolean;
  hasModel: boolean;
  hasSkeleton: boolean;
  stale: boolean;
  notice?: string;
}

async function readLedgerText(root: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "bynk.deploy.lock")));
  } catch {
    return undefined;
  }
}

export function registerDeploymentDiagram(
  context: vscode.ExtensionContext,
  hub: ViewRefresh,
  client: () => LanguageClient | undefined,
): void {
  let panel: vscode.WebviewPanel | undefined;
  let shown: DeploymentPayload | undefined;
  /** What the plan (or the lack of one) came to, without the live overlay. */
  let base: DeploymentPayload | undefined;
  /** When the plan drawn now started, and when a source file last changed. */
  let planStartedAt: number | undefined;
  let lastEditAt: number | undefined;
  let overlayTimer: ReturnType<typeof setTimeout> | undefined;
  let overlayFresh = false;
  let watchers: vscode.Disposable[] = [];
  const posts: PostSummary[] = [];
  /** What Refresh re-plans: held by the host, never read from the page. */
  let target: { root: vscode.Uri; environment: string } | undefined;
  let output: vscode.OutputChannel | undefined;
  const gate = new RefreshGate();
  /** True only while a PLAN runs: a revert or a versions check holds the gate too, but
   *  the page must not say "Planning…" for them. */
  let planActive = false;
  /** What the page may name (#267), as the host last sent it: the environments the
   *  dropdown offers, and the element ids whose source the host can open. */
  let envList: string[] = [];
  /** The architecture model the reveal table is built from (nothing without a server). */
  let arch: ArchModel | null = null;
  /** What each element id of the payload last POSTED opens: built from that payload's
   *  own model, so an id never means a context the drawing on show does not hold. */
  let locations = new Map<string, ArchLoc>();
  const tableFor = (p: DeploymentPayload): Map<string, ArchLoc> => {
    const model = p.model ?? p.skeleton;
    return model ? revealTable(model, arch) : new Map();
  };
  // #222: the opt-in version facet. What "Show versions" last came to, for the
  // environment and root it was asked for; the provider offers it only to a drawing
  // of the same environment in the same project.
  let versionsState: { root: string; environment: string; plan?: RevertPlan; note: VersionsNote } | undefined;
  let versionsSeq = 0;
  /** The running versions check's own cancellation: closing the panel stops the process. */
  let versionsRunning: vscode.CancellationTokenSource | undefined;
  const versionListeners = new Set<() => void>();
  const versionsFor = (): typeof versionsState =>
    versionsState && target && versionsState.root === target.root.toString() && versionsState.environment === target.environment ? versionsState : undefined;
  const versionsProvider: OverlayProvider = {
    facets: (model) => {
      const v = versionsFor();
      const out = new Map<string, Partial<Facets>>();
      if (!v?.plan || v.environment !== model.environment) return out;
      for (const [id, versions] of versionsFromRevertPlan(v.plan, model)) out.set(id, { versions });
      return out;
    },
    onDidChange: (l) => {
      versionListeners.add(l);
      return { dispose: () => void versionListeners.delete(l) };
    },
  };
  // #226: the size trend, from the size history that plans (this diagram's included) record.
  // `sizesFor` falls back to the last build's sizes when the environment has no plan history:
  // intended, and safe, because `sizeTrendFacets` shows a trend only for a Worker whose recorded
  // size is the one drawn.
  const sizeTrendProvider: OverlayProvider = {
    facets: (model) => {
      const h = target && model.environment === target.environment ? sizesFor(target.root, target.environment)?.history : undefined;
      return sizeTrendFacets(model, h);
    },
    onDidChange: (l) => onDidChangeWorkerSizes(l),
  };
  const shared = diagramMessages(context, "deployment diagram");
  context.subscriptions.push({ dispose: () => shared.dispose() });
  let latest = 0;
  /** The running plan's own cancellation: closing the panel stops the build. */
  let running: vscode.CancellationTokenSource | undefined;

  const post = (payload: DeploymentPayload, planning: boolean): void => {
    shown = payload;
    locations = tableFor(payload);
    posts.push({
      planning,
      planned: payload.planned === true,
      hasModel: payload.model !== undefined,
      hasSkeleton: payload.skeleton !== undefined,
      stale: payload.stale === true,
      ...(payload.notice ? { notice: payload.notice.kind } : {}),
    });
    if (posts.length > 200) posts.shift();
    const update: DeploymentUpdate = { type: "deployment", payload, planning };
    void panel?.webview.postMessage(update);
  };

  /** The overlay's inputs: the ledger and groups read locally, the contract diff from
   *  the language server. Nothing that paints or posts waits for the server. */
  let feedRoot: vscode.Uri | undefined;
  const feed = new OverlayFeed(
    async () => {
      const root = feedRoot;
      if (!root) return { groups: [], lock: undefined };
      const [groups, lock] = await Promise.all([readWorkerGroups(root), readLedgerText(root)]);
      return { groups, lock };
    },
    (fresh) => (feedRoot ? requestDriftRows(client(), hub, feedRoot, fresh) : Promise.resolve(null)),
  );

  /** The page's payload now: what the plan came to, with the live overlay. */
  const compose = (): DeploymentPayload | undefined => {
    if (!base || !feed.current) return undefined;
    const withExtras = withOverlay(base, feed.current, isStale(planStartedAt, lastEditAt));
    // The overlays' facets (versions) join the plan's Workers; the ledger says which may be reverted.
    const model = withExtras.model ? mergeFacets(withExtras.model, [versionsProvider, sizeTrendProvider]) : undefined;
    const note = versionsFor()?.note;
    return {
      ...withExtras,
      ...(model ? { model, revertable: revertibleWorkers(model, feed.current.lock) } : {}),
      ...(model && note ? { versions: note } : {}),
      environments: environmentChoices(envList, withExtras.environment),
      revealable: [...tableFor(withExtras).keys()],
    };
  };

  /** The environments the ledger records, for the dropdown. */
  const readEnvironments = async (root: vscode.Uri): Promise<string[]> => {
    const text = await readLedgerText(root);
    return text === undefined ? [] : lockEnvironments(text);
  };

  /** Fetch the architecture model the reveal table is built from. Without a language
   *  server, or on an older one, it is absent and nothing is openable: the same drawing
   *  without links. Returns whether it changed. */
  const refreshArch = async (root: vscode.Uri): Promise<boolean> => {
    const lsp = client();
    let next: ArchModel | null = null;
    if (lsp) {
      try {
        const files = await vscode.workspace.findFiles(new vscode.RelativePattern(root, "**/*.bynk"), "**/node_modules/**", 1);
        if (files.length > 0) next = await requestArchitectureModel(lsp, hub, files[0].toString());
      } catch {
        next = null;
      }
    }
    const changed = JSON.stringify(next) !== JSON.stringify(arch);
    arch = next;
    return changed;
  };

  /** Post the overlay again, only when it says something new: a re-post redraws. */
  const present = (): void => {
    const next = compose();
    if (!panel || !next) return;
    if (shown && JSON.stringify(shown) === JSON.stringify(next)) return;
    post(next, planActive);
  };

  /** Recompute the overlay from the ledger and the contract diff. NEVER plans. */
  const refreshOverlay = (fresh: boolean, delay = OVERLAY_DEBOUNCE_MS): void => {
    if (overlayTimer) clearTimeout(overlayTimer);
    overlayFresh ||= fresh; // a request for fresh rows is not lost to a later, ordinary one
    overlayTimer = setTimeout(() => {
      overlayTimer = undefined;
      const wantFresh = overlayFresh;
      overlayFresh = false;
      const t = target;
      if (!t || !panel) return;
      // `refresh` answers only if it is still the latest: an older answer cannot overwrite a newer one.
      void feed.refresh(wantFresh).then((next) => {
        if (next && target === t && panel) present();
      });
    }, delay);
  };

  /** Watch what moves the overlay (the ledger, the language server) and what makes
   *  the plan stale (a source file). None of them plans. */
  const watch = (): vscode.Disposable[] => {
    const inProject = (uri: vscode.Uri): boolean => target !== undefined && isWithin(target.root.fsPath, uri.fsPath);
    const out: vscode.Disposable[] = [];
    const lock = vscode.workspace.createFileSystemWatcher("**/bynk.deploy.lock");
    const onLedger = (uri: vscode.Uri): void => {
      if (inProject(uri)) refreshOverlay(true);
    };
    out.push(lock, lock.onDidChange(onLedger), lock.onDidCreate(onLedger), lock.onDidDelete(onLedger));
    const onSource = (uri: vscode.Uri): void => {
      if (!inProject(uri) || !marksStale(uri.fsPath, isPlanLockEvent(), target?.root.fsPath)) return;
      lastEditAt = Date.now();
      present();
      refreshOverlay(false); // a source edit also moves drift: the overlay, not a plan
    };
    const savedAt = new Map<string, number>();
    const onWatched = (uri: vscode.Uri): void => {
      const saved = savedAt.get(uri.fsPath);
      if (saved !== undefined && Date.now() - saved < SAVE_ECHO_MS) return; // the echo of a save already counted
      onSource(uri);
    };
    for (const glob of ["**/*.bynk", "**/bynk.toml", "**/bynk.schema.lock"]) {
      const w = vscode.workspace.createFileSystemWatcher(glob);
      out.push(w, w.onDidChange(onWatched), w.onDidCreate(onWatched), w.onDidDelete(onWatched));
    }
    // A save in the editor is told to us directly, not through the operating system's
    // file watcher (which is for changes made outside the editor: git, a terminal).
    out.push(
      vscode.workspace.onDidSaveTextDocument((doc) => {
        savedAt.set(doc.uri.fsPath, Date.now());
        onSource(doc.uri);
      }),
    );
    // The language server catching up (or restarting) turns "drift unknown" into drift.
    out.push(hub.onDidStartClient(() => refreshOverlay(true)), hub.onDidCommitRound(() => refreshOverlay(false)));
    return out;
  };

  /** What the page posted: default deny, checked against what the host last sent. The
   *  promise settles when the action has (a pick plans), so a test can await it. */
  const onPage = async (message: unknown): Promise<void> => {
    const action = pageAction(message, knownFrom(shown));
    if (!action) return;
    switch (action.kind) {
      case "pageError":
        (output ??= vscode.window.createOutputChannel("Bynk Deployment Diagram")).appendLine(`page error: ${action.text}`);
        return;
      case "shared":
        // Only `copyText` and `saveFile` reach here (checked by `pageAction`); a save
        // goes through the Save dialog, and the page names no path.
        shared.handle(message);
        return;
      case "reveal": {
        // The id is one the host sent; the location is the host's own.
        const loc = locations.get(action.id);
        if (!loc || !vscode.workspace.isTrusted || !target || !allowLocalWork(target.root) || !allowedPageUri(loc.uri)) return;
        void revealLocation(loc.uri, loc.range);
        return;
      }
      case "selectEnvironment":
        return selectEnvironment(action.name);
      case "pickEnvironment":
        return pickAnother();
      case "refresh":
        return refresh();
      case "action":
        return runAction(action);
      case "showVersions":
        return showVersions();
    }
  };

  const ensurePanel = (payload: DeploymentPayload): void => {
    const title = `Bynk: Deployment — ${payload.environment}`;
    if (panel) {
      panel.title = title;
      panel.reveal(undefined, true);
      return;
    }
    const created = (panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      title,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "out")],
      },
    ));
    watchers = watch();
    created.onDidDispose(() => {
      for (const w of watchers) w.dispose();
      watchers = [];
      if (overlayTimer) clearTimeout(overlayTimer);
      overlayTimer = undefined;
      panel = undefined;
      shown = undefined;
      base = undefined;
      arch = null;
      locations = new Map();
      feed.reset();
      feedRoot = undefined;
      versionsState = undefined;
      versionsSeq++; // a versions check still running has nowhere to land,
      versionsRunning?.cancel(); // and is stopped, so it does not hold the queue or the gate
      planStartedAt = undefined;
      lastEditAt = undefined;
      target = undefined;
      latest++; // a plan still running has nowhere to land,
      running?.cancel(); // and is stopped, so it does not hold the queue
    });
    created.webview.onDidReceiveMessage((message: unknown) => void onPage(message));
    const initial: DeploymentUpdate = { type: "deployment", payload, planning: true };
    created.webview.html = renderWebviewHtml({
      webview: created.webview,
      vendorScriptUris: [created.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "out", "elk.js"))],
      scriptUri: created.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "out", "deployment.js")),
      nonce: getNonce(),
      title: "Bynk: Deployment Diagram",
      globalName: "__BYNK_DEPLOYMENT__",
      payload: initial,
      bodyCss: DEPLOYMENT_PAGE_CSS,
    });
    created.reveal(vscode.ViewColumn.Beside, true);
  };

  /** Plan `environment` in `root` and show the answer. */
  const plan = async (root: vscode.Uri, environment: string): Promise<void> => {
    const planBody = async (): Promise<void> => {
        // Inside the gate: a refused (busy) request must not make the running plan's answer look stale.
        const mine = ++latest;
        if (feedRoot && feedRoot.toString() !== root.toString()) {
          feed.reset(); // another project: its drift is not this one's,
          arch = null; // and neither are its links
        }
        feedRoot = root;
        // Versions are for one environment of one project: another's are not these.
        if (versionsState && (versionsState.root !== root.toString() || versionsState.environment !== environment)) {
          versionsState = undefined;
          versionsSeq++;
        }
        target = { root, environment };
        void context.workspaceState.update(LAST_ENV_KEY, environment);
        envList = await readEnvironments(root);
        const startedAt = Date.now();
        await feed.quick();
        // The first paint: the skeleton of the groups and the ledger, "not planned yet",
        // before the plan starts. A Refresh of a drawn plan keeps that drawing, with the
        // plan running beside it, rather than blanking it.
        if (!(base?.model && base.environment === environment)) {
          base = planningPayload(environment);
          planStartedAt = undefined;
        }
        const first = compose();
        if (first) {
          ensurePanel(first);
          post(first, true);
          refreshOverlay(false, 0); // the drift, when the language server answers
          void refreshArch(root).then((changed) => changed && mine === latest && present());
        }
        let payload: DeploymentPayload;
        try {
          const cts = (running = new vscode.CancellationTokenSource());
          let result: Awaited<ReturnType<typeof runPlanReadOnly>>;
          let cancelled: boolean;
          try {
            result = await vscode.window.withProgress(
              {
                location: vscode.ProgressLocation.Notification,
                title: `Bynk: planning the deployment diagram for ${environment}…`,
                cancellable: true,
              },
              (_progress, token) => {
                // Cancelling the notification, or closing the panel, stops the one run.
                token.onCancellationRequested(() => cts.cancel());
                return runPlanReadOnly(root, deployArgs({ environment }, "plan"), cts.token);
              },
            );
          } finally {
            cancelled = cts.token.isCancellationRequested;
            if (running === cts) running = undefined;
            cts.dispose();
          }
          const outcome = planOutcomeKeepingPlan(result, cancelled);
          recordPlanSizes(root, { environment }, outcome); // #226: the diagram plans the whole environment, so its sizes feed the trend
          payload = payloadForOutcome(outcome, environment, await readWorkerGroups(root), undefined, result.stderr);
        } catch (e) {
          payload =
            e instanceof BynkNotFoundError
              ? failedPayload(environment, e.message, true)
              : failedPayload(environment, `bynk could not make the plan: ${String(e)}`);
        }
        if (mine !== latest || !panel) return; // a newer plan, or the panel closed: drop this answer
        base = payload;
        planStartedAt = payload.model ? startedAt : undefined;
        // The ledger may have moved while the plan ran: read it again, cheaply. The drift
        // is not waited for: the plan lands now, and the drift follows when it answers.
        await feed.quick();
        if (mine !== latest || !panel) return;
        const landed = compose();
        if (landed) post(landed, false);
        refreshOverlay(false, 0);
        // The links follow when the language server answers, as the drift does: a busy or
        // stuck server never keeps a finished plan off the page.
        void refreshArch(root).then((changed) => changed && mine === latest && present());
    };
    const ran = await gate.run(
      () => vscode.workspace.isTrusted,
      async () => {
        planActive = true;
        try {
          await planBody();
        } finally {
          planActive = false;
        }
      },
    );
    if (ran === "busy") {
      void vscode.window.showInformationMessage(BUSY_MESSAGE);
    } else if (ran === "untrusted") {
      void vscode.window.showInformationMessage(TRUST_MESSAGE);
      if (panel) {
        base = untrustedPayload(environment);
        planStartedAt = undefined;
        const msg = compose();
        if (msg) post(msg, false);
      }
    }
  };

  /** The page picked another environment: a name it was offered (`pageAction` checked
   *  it against the list the host sent), planned on the same terms as Refresh. */
  const mayAct = (): boolean => {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showInformationMessage(TRUST_MESSAGE);
      return false;
    }
    return pageMayAct({ trusted: true, hasTarget: target !== undefined, local: target !== undefined && allowLocalWork(target.root) });
  };

  /** The diagram is already running a plan, a revert or a versions check. */
  const BUSY_MESSAGE = "Bynk: the deployment diagram is already running a plan, a revert or a version check. Wait for it to finish.";

  /** "Revert…" on a Worker (#222). `pageAction` checked the action name, the
   *  environment on show and that the Worker is one the ledger records; they are
   *  checked again here against what the host holds now, and the preset is the host's
   *  own, derived from the model it drew. Then the existing `bynk.revert` runs: its
   *  dry run, its confirmation, and the extra production confirmation. */
  const runAction = async (action: { environment: string; worker: string }): Promise<void> => {
    if (!mayAct() || !target || !shown?.model) return;
    if (action.environment !== target.environment || action.environment !== shown.environment) return;
    if (!shown.revertable?.includes(action.worker)) return;
    const preset = revertPresetFor(action.worker, shown.model, action.environment);
    if (!preset) return;
    const ran = await gate.run(
      () => vscode.workspace.isTrusted,
      async () => {
        await vscode.commands.executeCommand("bynk.revert", preset);
        // A revert moves what is live: versions read before it are no longer true.
        if (versionsState) {
          versionsState = undefined;
          versionsSeq++;
          for (const l of versionListeners) l();
        }
      },
    );
    if (ran === "busy") void vscode.window.showInformationMessage(BUSY_MESSAGE);
    else if (ran === "untrusted") void vscode.window.showInformationMessage(TRUST_MESSAGE);
  };

  /** "Show versions" (#222): opt-in, for the environment on show only. It asks Cloudflare
   *  through `bynk revert --dry-run`, which reads the credentials itself; the extension
   *  reads none and prompts for none. A missing credential is a note on the page. */
  const showVersions = async (): Promise<void> => {
    if (!mayAct() || !target || !shown?.model) return;
    const t = target;
    const key = { root: t.root.toString(), environment: t.environment };
    const mine = ++versionsSeq;
    const ran = await gate.run(
      () => vscode.workspace.isTrusted,
      async () => {
        versionsState = { ...key, note: { kind: "running", text: "Asking Cloudflare for the live versions…" } };
        present();
        let state: NonNullable<typeof versionsState>;
        const cts = (versionsRunning = new vscode.CancellationTokenSource());
        const log = (line: string): void => (output ??= vscode.window.createOutputChannel("Bynk Deployment Diagram")).appendLine(line);
        try {
          // Cancellable, like the plan: a slow Cloudflare read holds the shared plan queue.
          const result = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Bynk: asking Cloudflare for the live versions of ${key.environment}…`, cancellable: true },
            (_p, token) => {
              token.onCancellationRequested(() => cts.cancel());
              return runPlanReadOnly(t.root, revertArgs({ environment: key.environment }, "dryRun"), cts.token);
            },
          );
          const outcome = revertOutcome(result, cts.token.isCancellationRequested);
          if (outcome.kind === "credentials") state = { ...key, note: { kind: "credentials", text: VERSIONS_NEED_CREDENTIALS } };
          else if (outcome.kind === "cancelled") {
            state = { ...key, note: { kind: "failed", text: "Cancelled: the versions were not read. Nothing was changed." } };
          } else if (outcome.kind === "failed") {
            log(`versions check failed: ${pageErrorLine(outcome.detail)}`);
            state = { ...key, note: { kind: "failed", text: "bynk could not read the live versions. Nothing was changed. The detail is in the Bynk Deployment Diagram output." } };
          } else {
            state = {
              ...key,
              plan: outcome.plan,
              note:
                outcome.kind === "refused"
                  ? { kind: "refused", text: "bynk would refuse a revert right now; the versions it reported are shown." }
                  : { kind: "ok", text: "Live and rollback-target versions from Cloudflare, as of now." },
            };
          }
        } catch (e) {
          if (!(e instanceof BynkNotFoundError)) log(`versions check failed: ${pageErrorLine(String(e))}`);
          state = {
            ...key,
            note: {
              kind: "failed",
              text: e instanceof BynkNotFoundError ? e.message : "bynk could not read the live versions. Nothing was changed. The detail is in the Bynk Deployment Diagram output.",
            },
          };
        } finally {
          if (versionsRunning === cts) versionsRunning = undefined;
          cts.dispose();
        }
        // Dropped when another request started, or the environment or project moved on while it ran.
        if (mine !== versionsSeq || !panel || !target || target.root.toString() !== key.root || target.environment !== key.environment) return;
        versionsState = state;
        for (const l of versionListeners) l();
      },
    );
    if (ran === "busy") void vscode.window.showInformationMessage(BUSY_MESSAGE);
    else if (ran === "untrusted") void vscode.window.showInformationMessage(TRUST_MESSAGE);
  };

  const selectEnvironment = async (name: string): Promise<void> => {
    if (!mayAct() || !target || gate.busy || !validEnvironmentName(name)) return;
    await plan(target.root, name);
  };

  /** "Other…": the host's own picker (so `validEnvironmentName` applies), for an
   *  environment the ledger does not record yet. The page names nothing. */
  const pickAnother = async (): Promise<void> => {
    if (!mayAct() || !target || gate.busy) return;
    const root = target.root;
    const name = await pickEnvironment(root, { placeHolder: "Which environment should the deployment diagram show?" });
    if (name === undefined || !validEnvironmentName(name) || !panel || !vscode.workspace.isTrusted || gate.busy) return;
    await plan(root, name);
  };

  const refresh = async (): Promise<void> => {
    // Trust is checked again here, when the request is handled, and a re-plan
    // names only what the host holds.
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showInformationMessage(TRUST_MESSAGE);
      if (target) {
        base = untrustedPayload(target.environment);
        planStartedAt = undefined;
        const msg = compose();
        if (msg) post(msg, false);
      }
      return;
    }
    if (!target || gate.busy) return;
    // A mixed workspace: the root must still be a local folder, as at the command.
    if (!allowLocalWork(target.root)) return;
    await plan(target.root, target.environment);
  };

  const show = async (preset?: unknown): Promise<DeploymentPayload | undefined> => {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showInformationMessage(TRUST_MESSAGE);
      return undefined;
    }
    const root = await findProjectRoot();
    if (!root) {
      void vscode.window.showErrorMessage("Bynk: no bynk.toml found in the workspace.");
      return undefined;
    }
    let environment: string | undefined;
    if (typeof preset === "string") {
      if (!validEnvironmentName(preset)) {
        void vscode.window.showErrorMessage(
          `Bynk: ${JSON.stringify(preset)} is not an environment name (no spaces, and not starting with \`-\`).`,
        );
        return undefined;
      }
      environment = preset;
    } else {
      // The workspace's last environment, when it is still listed; a stored one that is
      // not falls back to `default` and plans only that; none stored asks, as before.
      const listed = environmentChoices(await readEnvironments(root));
      const chosen = chooseEnvironment(context.workspaceState.get<unknown>(LAST_ENV_KEY), listed);
      environment =
        chosen.kind === "use"
          ? chosen.name
          : await pickEnvironment(root, { placeHolder: "Which environment should the deployment diagram show?" });
    }
    if (environment === undefined) return undefined;
    await plan(root, environment);
    return shown;
  };

  context.subscriptions.push(
    { dispose: () => panel?.dispose() },
    { dispose: () => output?.dispose() },
    versionsProvider.onDidChange(() => present()),
    sizeTrendProvider.onDidChange(() => present()),
    registerLocalCommand("bynk.showDeploymentDiagram", (preset?: unknown) => show(preset)),
    // Not in package.json: what the open page was given, for the integration tests.
    vscode.commands.registerCommand("bynk._deploymentDiagram", () => shown),
    // Test seams (not in package.json): the shape of each post, in order, and the
    // cancel the progress notification's button makes (the test API cannot press it).
    vscode.commands.registerCommand("bynk._deploymentPosts", () => [...posts]),
    // The page's postMessage, as the host receives it (a test cannot post from inside a webview).
    vscode.commands.registerCommand("bynk._deploymentPageMessage", (message: unknown) => onPage(message)),
    // Answers whether a plan was in flight to cancel, so a test waits for that rather than race it.
    vscode.commands.registerCommand("bynk._cancelDeploymentPlan", (): boolean => {
      if (!running) return false;
      running.cancel();
      return true;
    }),
  );
}

const DEPLOYMENT_PAGE_CSS = `
  .bynk-deploy-bar { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
  .bynk-deploy-notice, .bynk-deploy-entries, .bynk-deploy-orphans { margin: 8px 0; padding: 6px 10px; border-left: 3px solid var(--vscode-panel-border, currentColor); }
  .bynk-deploy-notice--refused, .bynk-deploy-notice--failed, .bynk-deploy-refusals { border-left-color: var(--vscode-editorError-foreground, red); }
  .bynk-deploy-notice--unavailable, .bynk-deploy-notice--untrusted, .bynk-deploy-notice--cancelled, .bynk-deploy-warnings { border-left-color: var(--vscode-editorWarning-foreground, orange); }
  .bynk-deploy-page h2 { font-size: 1em; margin: 0 0 4px; }
  .bynk-deploy-page ul { margin: 4px 0; padding-left: 20px; }
  .bynk-deploy-note { color: var(--vscode-descriptionForeground); margin: 2px 0; }
  .bynk-deploy-legend { margin-top: 10px; font-size: 0.9em; }
  .bynk-deploy-page button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; border-radius: 2px; padding: 2px 8px; cursor: pointer; }
  .bynk-deploy-page button:disabled { opacity: 0.5; cursor: default; }
`;
