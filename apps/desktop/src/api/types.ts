/** Mirrors of the engine API's read models. */

export interface EngineConnection {
  url: string;
  token: string;
}

export interface Project {
  id: string;
  title: string;
  created_at: number;
  mode: string;
  approvals: string[];
  // Home-grid read model (review 4) — denormalized engine-side; all
  // optional so old metas stay valid.
  updated_at?: number | null;
  thumb_hash?: string | null;
  aspect?: string | null;
  duration_s?: number | null;
  // Quick tool sessions: the finished artifact of the session's own node.
  // The durable answer to "did this finish?" — /jobs only carries the newest
  // 200 rows across every project, so an old session's are long gone.
  tool_artifact_hash?: string | null;
  // Video projects: the export's artifact for the graph as it stands. The
  // same answer for the same reason, and what makes a tile "Final".
  export_artifact_hash?: string | null;
  // Promotion provenance. Advisory both ways: either side can be deleted and
  // nothing rewrites the survivor, so an id that no longer resolves against
  // the project list means "no link", not "broken".
  promoted_to?: string[] | null;   // on a script session: the videos made
  promoted_from?: string | null;   // on a video: the session it came from
}

export type ToolKind = "script" | "thumbnail" | "voiceover" | "image" | "music" | "clip";

export type Checkpoint = "script" | "storyboard";

export interface ScreenplayScene {
  id: string;
  duration_s: number;
  narration: string;
  visual: string;
  motion: string;
  onscreen_text: string | null;
}

export interface Screenplay {
  title: string;
  hook: string;
  scenes: ScreenplayScene[];
}

export type NodeStatus =
  | "queued"
  | "rendering"
  | "draft"
  | "final"
  | "failed"
  | "cancelled"
  | "pinned"
  // Deliberately not rendered: the compiler skips a node that feeds nothing,
  // e.g. the keyframe of a scene conditioned on an uploaded image. Mirrors
  // SCENE_NODE_STATUSES in the engine — test_ui_contract compares the two.
  | "skipped"
  // Waiting on a person, not on the queue: a scene added from the board has
  // no prompt or narration until someone writes one, and nothing downstream
  // of it can render either. The compiler enqueues none of them.
  | "blocked"
  // Beginner mode: behind a checkpoint the user has not approved. The engine
  // will not enqueue it until they do, so no job exists for it yet.
  | "held";

/** A non-fatal signal from a job that finished — `error` means it did not.
 * The code is an id (mirrors NOTICE_CODES in the engine's notices.py;
 * test_ui_contract compares it against the notices.json catalog) and `data`
 * carries the numbers the catalog message interpolates. */
export interface NodeNotice {
  code: string;
  data: Record<string, string | number>;
}

/** One alternate take of a node — a prior identity a regenerate displaced
 * (distinct from a split scene's sequential `clip_takes`). Selecting one is
 * a metadata swap onto an artifact already on disk when `available`. */
export interface TakeInfo {
  output_hash: string;
  seed: number;
  /** The model this take was rendered with. Selecting a take restores its
   * whole identity, model included — so a `cloud:*` take re-renders on the
   * user's BYOK key. The picker has to say so before it is clicked. */
  model: string | null;
  /** Recorded time; null for the live identity's synthetic row. */
  at: number | null;
  available: boolean;
  current: boolean;
}

export interface NodeState {
  node_id: string;
  status: NodeStatus;
  progress: number;
  error: string | null;
  /** Absent on engines older than the field. */
  notices?: NodeNotice[];
  artifact_hash: string | null;
  params: Record<string, unknown>;
  seed: number;
  model: string | null;
  pinned: boolean;
  /** Present only once the node has recorded takes. */
  takes?: TakeInfo[];
  /** The voice this narration node actually speaks in: its picked
   * `voice_id`, or what its style brief resolves to. `params.voice` is only
   * the wish — the brief "narrator" is read by Sarah — and the mapping is
   * the narration backend's own, so the engine answers rather than the
   * client re-deriving it. Null off a chain that narrates elsewhere;
   * absent on every other kind, and on engines older than the field. */
  resolved_voice?: string | null;
}

/** The Story Graph itself, as GET /projects/{id}/graph returns it.
 *
 * The board is a *view* of this graph shaped for the storyboard — scenes with
 * slots, aux nodes by name. The flowchart view needs the graph underneath:
 * the board cannot express an edge, and an edge is the thing a node canvas
 * exists to show and rewire. Mirrors StoryGraph in graph/model.py. */
export interface GraphNode {
  id: string;
  kind: string;
  params: Record<string, unknown>;
  seed: number;
  model: string | null;
  pinned: boolean;
  frozen_hash: string | null;
}

export interface GraphEdge {
  src: string;
  dst: string;
  /** The named input on `dst`. One edge per port — connecting replaces. */
  port: string;
}

export interface StoryGraph {
  version: number;
  nodes: Record<string, GraphNode>;
  edges: GraphEdge[];
}

export interface SceneCardModel {
  scene_id: string;
  // keyframe/narration can be removed via remove_node patches; clip never is.
  keyframe: NodeState | null;
  /** What is actually on the clip's keyframe port, when that is NOT the
   * generated `keyframe` node — i.e. the image the user supplied. Absent in
   * the ordinary case rather than duplicating the state above it, because
   * the board is re-fetched through every render.
   *
   * The card draws this; the flowchart still reads `keyframe` for the
   * generated node's own status, which is `skipped` once displaced. */
  still?: NodeState | null;
  clip: NodeState;
  narration: NodeState | null;
  // Sequential takes of a split scene, beyond the first clip.
  clip_takes?: (NodeState | null)[];
}

export interface Board {
  scenes: SceneCardModel[];
  aux: Record<string, NodeState>;
  /** Per-scene seconds from the assembled cut — absent until a timeline
   * exists (and on engines older than this field). */
  assembled_durations?: Record<string, number>;
  /** Whether any scene burns an on-screen title. Overlays are timeline
   * params and the board carries node status, so this is the only way the
   * client can know — and it needs to, because an ffmpeg that cannot draw
   * text fails the export only after a full-quality re-render. Absent on
   * engines older than the field. */
  has_onscreen_text?: boolean;
}

export interface HardwareGPU {
  vendor: string;
  name: string;
  vram_gb: number;
  backend: string;
  /** NVIDIA only, as nvidia-smi reports them; null where the probe could
   * not tell. An engine older than these fields leaves them out. */
  driver_version?: string | null;
  compute_capability?: string | null;
}

/**
 * An engine exit the app did not ask for.
 *
 * Lives here rather than in `electron/` because both sides read it: the
 * shell fills it in, the renderer renders it. `signal` is a plain string
 * because the renderer is typed against `vite/client` alone and has no
 * `NodeJS.Signals` to widen from.
 */
export interface EngineCrash {
  /** Exit code, or null when a signal ended it. */
  code: number | null;
  signal: string | null;
  /** The engine's last output lines, token-redacted, oldest first. */
  tail: string[];
  /** ISO 8601, so a pasted report says when. */
  at: string;
}

/**
 * What the shell knows about the computer the app runs on, for a problem
 * report.
 *
 * Shared for the reason `EngineCrash` is. The engine's `/system` names only
 * the operating system's family, which on a paired engine is the other
 * machine's. The version a user is running and the folder their own paths
 * start with are facts only the shell can read. `home` and `user` are there
 * to be taken OUT of a report, never put into one.
 */
export interface ShellFacts {
  /** `process.platform`: "win32", "darwin", "linux". */
  platform: string;
  /** The operating system's own version ("10.0.26100", "15.2"); the kernel
   * release on Linux. */
  version: string;
  /** `process.arch`: "x64", "arm64". */
  arch: string;
  /** Linux only: the distribution's own name ("Ubuntu 26.04 LTS"). */
  distro: string | null;
  home: string | null;
  user: string | null;
}

/**
 * What one update check found, as the shell reports it to About.
 *
 * Here for the reason `EngineCrash` is: the shell fills it in and the
 * renderer reads it, and one type is what lets the compiler hold the two to
 * the same reasons. A reason names an answer About has its own words for,
 * so no sentence is composed on the shell's side of the bridge.
 */
export interface UpdateCheckResult {
  /** The newest release's version, without the tag's leading "v". */
  latest: string | null;
  /** That release's page. */
  url: string | null;
  /** Why the check failed, in the shell's terms; null when it did not. */
  error: string | null;
  /** `no-release`: the feed has nothing published yet (GitHub's 404).
   * `rate-limited`: GitHub refused this address for now (403 or 429). */
  reason?: "no-release" | "rate-limited";
  /** When GitHub said to try again, in epoch seconds, if it said. */
  retryAt?: number | null;
}

export interface SystemInfo {
  hardware: {
    os: string;
    arch: string;
    ram_gb: number;
    disk_free_gb: number;
    gpus: HardwareGPU[];
    primary_gpu: HardwareGPU | null;
    tier: "S" | "A" | "B" | "C";
  };
  recommendations: {
    task: string;
    model: ModelEntry | null;
    reason: string;
  }[];
  backend_mode: string;
  /** Whether this engine's ffmpeg can draw text: true once the engine has
   * burned in a title and a caption with the font it ships. A build without
   * libass cannot, and an export with on-screen titles or burned-in
   * captions is then refused, so the setup surface has to say so first.
   * `null` means ffmpeg was not found at all, which fails louder on its
   * own; `undefined` means an engine older than the field. */
  ffmpeg_drawtext?: boolean | null;
  /** Resolved per-task routing — absent on engines older than this field. */
  backends?: {
    chain: string[];
    comfy_kinds_auto: boolean;
    tasks: BackendTask[];
  };
}

export interface BackendTask {
  kind: string;
  backend: string | null;
  installed_models: string[];
}

/* ---- ComfyUI node packs and workflows (Settings → Workflows) ---- */

/** A catalog entry: third-party ComfyUI nodes, inert until granted. */
export interface NodePack {
  id: string;
  name: string;
  repo: string;
  summary: string;
  nodes: string[];
  enabled: boolean;
  /** The version the grant pinned, present only while enabled. */
  version: string | null;
}

export interface NodePacks {
  /** The engine's own wording for what enabling a pack permits. Shipped
   * with every response so no client can present the action without the
   * sentence — it is displayed verbatim, never paraphrased. */
  warning: string;
  builtin_nodes: string[];
  packs: NodePack[];
}

/** What importing a workflow would do, before it does it. */
export interface WorkflowReview {
  class_types: string[];
  packs_required: string[];
  /** Packs this document needs that are not enabled. Non-empty means the
   * engine refuses the import (409) until they are. */
  packs_missing: string[];
  /** Node types matching nothing at all — not builtin, not in any pack. */
  unknown_nodes: string[];
  /** `%%TOKEN%%` slots the engine fills per render. A workflow with none
   * still renders; it just renders the same thing every time. */
  placeholders: string[];
  warnings: string[];
}

export interface InstalledWorkflow {
  name: string;
  nodes: number;
  placeholders: string[];
  /** False for a file on disk that cannot be parsed. Listed anyway: it
   * still shadows a packaged template of the same name. */
  readable: boolean;
}

export type LicenseVerdict = "commercial" | "conditions" | "personal-only";

export interface ModelLicense {
  id: string;
  commercial: boolean;
  verdict: LicenseVerdict;
  notes: string;
}

export interface ModelFile {
  url: string;
  dest: string;
  sha256: string;
  size: number;
}

/** One manifest entry, as embedded in /system recommendations. */
export interface ModelEntry {
  id: string;
  task: string;
  family: string;
  version: string;
  quant: string;
  requirements: { vram_gb: number; ram_gb: number; disk_gb: number; backends: string[] };
  quality_score: number;
  speed_score: number;
  license: ModelLicense;
  // Empty = nothing to download; the model is served externally (e.g. Ollama).
  files: ModelFile[];
  comfy_graph_template: string;
  /** User-added entry (outside the curated catalog): neutral "custom" tag
   * and a license self-ack badge instead of curated verdicts. */
  custom: boolean;
}

/** A /models row: manifest entry plus live install state. */
export interface ModelRow extends ModelEntry {
  size_bytes: number;
  downloaded: boolean;
  downloading: boolean;
  progress: { done: number; total: number } | null;
  /** Resumable bytes on disk for an interrupted, not-currently-running
   * download (completed files + .part remnants); 0 otherwise. */
  partial_bytes: number;
}

/** GET /readiness — which tier will actually serve each node kind.
 * Verdicts, reasons and fix types are wire contracts mirrored from the
 * engine's readiness.py; test_ui_contract compares the sets, so a value
 * added on one side without the other fails the engine suite. */
export type ReadinessVerdict = "ready" | "degraded" | "placeholder" | "will_fail";

export type ReadinessReason =
  | "ok"
  | "still_clip_tier"
  | "no_model_installed"
  /** Weights (or a server) are fine — nothing in this engine's backend
   * chain can use them, so a download would change nothing. */
  | "backend_not_configured"
  /** The node names a model ComfyUI will not run; something else renders
   * it instead. */
  | "model_ignored"
  | "llm_server_down"
  | "llm_model_missing"
  | "cloud_key_missing"
  | "cloud_model_unknown"
  | "comfyui_down"
  | "no_ffmpeg"
  /** ffmpeg runs, and draws nothing where the export needs text drawn
   * (its burned-in captions), so the export refuses before it renders a
   * scene. */
  | "ffmpeg_cannot_draw_text"
  /** The engine sits in a folder whose path is too long for espeak-ng to
   * find its data, so every Kokoro narration fails. `data` carries
   * `path_bytes` and `path_limit`. */
  | "install_path_too_long"
  /** A cloned narration on an engine where chatterbox-tts is missing or
   * will not load. `data.cloning_reason` is the engine's own sentence, the
   * same one GET /voices sends as `cloning_reason`. */
  | "clone_unavailable";

export type ReadinessFix =
  | { type: "download"; model_id: string; size_bytes: number }
  | { type: "pick_model"; task: string }
  | { type: "configure_provider"; provider: string }
  /** Set up LocalCut's own copy of a program (POST /programs/:id/setup).
   * Offered only where that copy would become the one the engine runs;
   * `size_bytes` is the download. `program` is a GET /programs id. */
  | { type: "setup_program"; program: string; size_bytes: number }
  /** Pull the model a row lacks through the Ollama that answers at the
   * engine's address, the user's own or LocalCut's (POST
   * /programs/:id/pull). `size_bytes` is the catalog's estimate, null for a
   * model it does not hold. */
  | { type: "pull_model"; program: string; model: string; size_bytes: number | null };

export interface ReadinessRow {
  kind: string;
  /** The model the row was judged for — the node's own on a project row,
   * or what Auto resolves to when the engine can name it. */
  model: string | null;
  backend: string | null;
  verdict: ReadinessVerdict;
  reason: ReadinessReason;
  data: Record<string, string | number | boolean>;
  fix: ReadinessFix | null;
}

/* ---- Programs (GET /programs, docs/programs.md) ----
   The programs real output needs and LocalCut does not ship. Everything
   below crosses the wire as a code the desktop words from its own catalog
   (i18n/en/programs.json); each union mirrors a closed set in the engine's
   programs/__init__.py, and test_ui_contract compares the two. */

export type ProgramId = "ffmpeg" | "ollama" | "comfyui";

/** Whether the program the engine would use is there and works. */
export type ProgramState = "ready" | "missing" | "broken";

/** Why a program is missing or broken. */
export type ProgramProblem =
  | "not_found"
  | "ffprobe_missing"
  | "does_not_run"
  | "unreachable"
  | "unexpected_response";

/** Where the program the engine uses comes from. `managed` is LocalCut's
 * own copy, `configured` the variable in the row's `setting`, `data_dir` a
 * binary in <data_dir>/bin, `path` the engine's PATH, and `default` a
 * server at its usual address. */
export type ProgramSource = "managed" | "configured" | "data_dir" | "path" | "default";

/** Why the engine cannot set a program up itself. */
export type SetupUnavailableReason =
  | "platform_not_supported"
  | "program_not_supported"
  | "gpu_not_supported";

/** A build a program has besides its vendor's usual one, which a client may
 * ask a setup for by name. `cpu` runs on the processor: what a Linux machine
 * with no card a build is pinned for gets, also offered once the card's own
 * builds could not use it. */
export type ProgramBuild = "older_drivers" | "cpu";

/** What a running setup is doing, in the order it does it. A program that
 * runs as a server goes on to `starting` it and `pulling` its model, and a
 * pull asked for on its own is a job of `pulling` alone. */
export type SetupPhase =
  | "downloading"
  | "verifying"
  | "unpacking"
  | "checking"
  | "installing"
  | "starting"
  | "pulling";

/** How a setup ended. */
export type SetupOutcome = "done" | "failed" | "cancelled";

/** Why a setup failed. */
export type SetupFailure =
  | "no_space"
  | "download_failed"
  | "download_gone"
  | "size_mismatch"
  | "checksum_mismatch"
  | "unpack_failed"
  | "does_not_run"
  | "in_use"
  | "install_failed"
  | "gpu_not_usable"
  | "did_not_start"
  | "pull_failed";

/** What LocalCut's own copy of a server is doing. */
export type ServerState = "stopped" | "starting" | "running" | "crashed";

/** Why LocalCut's own copy of a server is stopped or crashed. */
export type ServerReason =
  | "own_server"
  | "stopped"
  | "port_in_use"
  | "cannot_start"
  | "no_answer"
  | "exited";

/** LocalCut's copy of a server program, as the engine supervises it. */
export interface ProgramServer {
  state: ServerState;
  reason: ServerReason | null;
  /** The same reason in English, with what the program printed last. */
  error: string | null;
  pid: number | null;
  /** Where it answers, once it has been started. */
  url: string | null;
  restarts: number;
  /** Its log on the engine's machine (GET /programs/:id/log serves it). */
  log: string;
}

/** The setup running now. `done` and `total` are bytes while downloading,
 * verifying and unpacking, and 0 of 0 in the other phases. */
export interface ProgramJob {
  id: string;
  phase: SetupPhase;
  done: number;
  total: number;
  /** Measured over the last few seconds of the download, the unpack or the
   * pull; null otherwise. The screens show an average of these readings
   * (lib/setupTime). */
  bytes_per_s: number | null;
  /** Which of the vendor's builds it sets up; null for the usual one. */
  build?: ProgramBuild | null;
}

/** How the last setup in this engine's life ended. */
export interface ProgramLastSetup {
  job: string;
  outcome: SetupOutcome;
  reason: SetupFailure | null;
  /** The same failure in English, for logs and the CLI. */
  error: string | null;
  /** Which build it set up, or tried to; null for the usual one. */
  build?: ProgramBuild | null;
}

/** LocalCut's own copy, in <data_dir>/programs/<id>. */
export interface ProgramManagedCopy {
  location: string;
  /** As the setup recorded it when the copy was put there. */
  bytes: number;
  version: string | null;
  /** Which of the vendor's builds it is; null for the usual one. */
  build?: ProgramBuild | null;
  /** Whether it is the build pinned now, whole. */
  current: boolean;
  /** Whether the engine runs it: a configured path or <data_dir>/bin
   * outranks it. For a server, whether it is the one answering. */
  in_use: boolean;
  /** A program that runs as a server (Ollama): what LocalCut's copy is doing. */
  server?: ProgramServer;
}

/** What a setup would do on the engine's machine. The sizes are exact,
 * and null when `available` is false. */
export interface ProgramSetupInfo {
  available: boolean;
  unavailable_reason: SetupUnavailableReason | null;
  /** False when something outranks LocalCut's copy, so setting it up
   * would not change what the engine runs. */
  takes_effect: boolean;
  version: string | null;
  url: string | null;
  download_bytes: number | null;
  install_bytes: number | null;
  /** A program that serves a model: the one a setup would pull into
   * LocalCut's copy and about how much it adds (null when the catalog does
   * not know it), or null when the copy has it. */
  pull?: { model: string; bytes: number | null } | null;
  /** A program pinned per GPU vendor (ComfyUI): the vendor whose build this
   * machine gets, as /system names vendors and which of its builds; null
   * for a build that serves every card and for the processor's build. */
  gpu?: string | null;
  build?: ProgramBuild | null;
  /** The vendor's other builds and the processor's where one is pinned,
   * which a setup can be asked for instead. */
  builds?: ProgramBuildChoice[];
  job: ProgramJob | null;
  last: ProgramLastSetup | null;
}

export interface ProgramBuildChoice {
  /** Null for the vendor's usual build, when the machine gets another. */
  build: ProgramBuild | null;
  download_bytes: number;
  install_bytes: number;
}

export interface ProgramInfo {
  id: ProgramId;
  state: ProgramState;
  problem: ProgramProblem | null;
  source: ProgramSource;
  /** A path for FFmpeg, a URL for the servers: where the engine looks,
   * even when nothing is there. On a paired engine, that machine's. */
  location: string;
  /** The variable that sets `location`. */
  setting: string;
  version: string | null;
  /** FFmpeg: `draws_text`. The LLM server: `server`, the script `model`
   * and `model_present`. ComfyUI: nothing yet. */
  checks: {
    draws_text?: boolean | null;
    server?: "ollama" | "other" | null;
    model?: string;
    model_present?: boolean | null;
  };
  managed: ProgramManagedCopy | null;
  setup: ProgramSetupInfo;
}

/** GET /programs. Paths are the engine machine's own. */
export interface ProgramsReport {
  /** The engine machine as a pin names it ("windows-x64", "linux-arm64"
   * and so on), or null for one no pin can name. */
  platform: string | null;
  programs_dir: string;
  programs_bytes: number;
  disk_free_bytes: number;
  /** <data_dir>/bin, where a binary put by hand outranks LocalCut's copy.
   * Absent on engines older than the field. */
  bin_dir?: string;
  /** Where the engine keeps model weights, the folder ComfyUI is pointed
   * at. Absent on engines older than the field. */
  models_dir?: string;
  programs: ProgramInfo[];
}

export type ProviderId = "anthropic" | "openai" | "google" | "fal";

export interface Provider {
  id: ProviderId;
  label: string;
  capabilities: string[];
  configured: boolean;
}

/**
 * What an edit says about itself, built by the engine from the compiled ops
 * rather than taken from the model. `summary` is the headline: the model's
 * own sentence only when nothing in it is wrong against the ops. `changes`
 * is one plain line per change the ops make. `mismatch` quotes a model
 * sentence that was set aside and says what the ops do instead.
 */
interface EditDescription {
  summary: string;
  changes: string[];
  mismatch: string | null;
}

/** POST /projects/:id/edit — what the LLM's plan actually did. */
export interface EditResult extends EditDescription {
  ops: number;
  dirty: string[];
  warnings: string[];
}

/**
 * A dry-run edit: what applying it WOULD do, and everything needed to apply
 * it later without asking the model again.
 *
 * `plan` is deliberately opaque here. It is the engine's own `EditPlan`
 * echoed back verbatim, and the desktop neither reads nor edits it — giving
 * it a shape would invite exactly that. `/edit/apply` re-validates every op
 * against the same whitelist the LLM's output goes through, so the round
 * trip through this client grants the plan no authority it did not have.
 *
 * `revision` is the graph revision the plan was compiled against. Sending it
 * back is what makes a stale plan refuse with a 409 rather than land on a
 * project that has moved on.
 */
export interface EditProposal extends EditDescription {
  plan: unknown;
  revision: string | null;
  ops: number;
  /** The compiled patch ops, for a caller that wants to show the specifics. */
  planned: Record<string, unknown>[];
  dirty: string[];
  warnings: string[];
}

/** What the next undo/redo step would revert — mirrors SNAPSHOT_KINDS in
 * the engine's project/store.py (test_ui_contract compares the kinds
 * against the historyKinds catalog). */
export interface HistoryDescriptor {
  kind: string;
  summary: string | null;
  node_id: string | null;
}

export interface SavePointInfo {
  id: string;
  label: string;
  at: number;
}

/** GET /projects/:id/history — depths and descriptors, never snapshots. */
export interface HistoryInfo {
  undo_depth: number;
  redo_depth: number;
  undo_top: HistoryDescriptor | null;
  redo_top: HistoryDescriptor | null;
  savepoints: SavePointInfo[];
}

/** GET/PUT /models/defaults — persisted per-task default models. `tasks`
 * lists the tasks the engine honors; the picker renders only those. */
export interface ModelDefaults {
  defaults: Record<string, string>;
  tasks: string[];
  /** Task -> what "Auto" resolves to with any stored default ignored, which
   * is the only honest thing to label the Auto option with: choosing Auto is
   * what discards the stored pick. `null` means nothing would render it.
   * Optional so an engine that predates the field degrades to a bare
   * "Auto" rather than to "nothing installed". */
  auto?: Record<string, string | null>;
}

export interface Job {
  id: string;
  project_id: string;
  status: "queued" | "rendering" | "done" | "failed" | "cancelled";
  progress: number;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  /** The model the backend reported actually using (null when the backend
   * has no meaningful model name — assembly, mock). */
  model: string | null;
  /** `quality` is what separates a finalize from a draft render — the
   * engine has always sent it (JobSpec defaults it to "draft"); nothing
   * here had asked. Optional so an engine older than the field reads as
   * "not a finalize" rather than throwing. */
  spec: { node_id: string; kind: string; quality?: string };
}

/** GET /llm/models — what the script tool's model picker can offer.
 * `available` is the engine's routing answer, not just server liveness. */
export interface LlmModels {
  available: boolean;
  default: string;
  models: string[];
}

/** GET /projects/{id}/artifacts/{hash}/peaks — the waveform shape of an
 * audio artifact, computed and cached engine-side. Peaks are 0..1. */
export interface AudioPeaks {
  bins: number;
  duration_s: number;
  peaks: number[];
}

/** GET /storage — Settings → Storage. */
export interface StorageInfo {
  /** The directory every figure below is measured from — About names it,
   * since on a remote engine it is not this machine's disk. Absent on
   * engines older than the field. */
  data_dir?: string;
  projects: { id: string; title: string; bytes: number }[];
  models_bytes: number;
  cache_bytes: number;
  /** What renders left in the working folder of LocalCut's own ComfyUI
   * (`POST /storage/comfyui/cleanup` clears it). Null when that copy has
   * never run on the engine; absent on engines older than the field. */
  comfyui_bytes?: number | null;
  disk_free_bytes: number;
  disk_total_bytes: number;
}

/** The `metadata` node's artifact — the text half of the publish kit, as
 * `backends/llm.py::_parse_metadata` writes it. `hashtags` arrive WITHOUT
 * the leading `#` (the engine strips it), so anything that displays them
 * adds it back rather than assuming it is there. */
export interface PublishKit {
  title: string;
  description: string;
  hashtags: string[];
}

/** `/system/etas`: the engine's own render-time medians, keyed by node kind
 * then quality ("draft" | "final"). `samples` is how many completed jobs the
 * median was taken over — a one-sample median is a single observation, and
 * the UI is entitled to say so. Empty until that machine has rendered
 * something; an absent kind means "no data", never "instant". */
export type EngineEtas = Record<string, Record<string, { seconds: number; samples: number }>>;

/** One rung of the engine's OOM ladder (`scheduler.FALLBACK_LADDER`): the
 * spec params a retry runs with after the previous attempt ran out of
 * memory. `resolution_scale` is the part worth saying out loud — the retry
 * that finally succeeds produces a SMALLER render than the one that failed,
 * and without this nothing on screen says so. */
export interface OomFallback {
  resolution_scale?: number;
  offload?: string;
}

export type EngineEvent =
  // job.* events carry project_id so a subscriber (the WS is a global stream)
  // can drop events for a project it isn't viewing — node ids like "timeline"
  // exist in every project and would otherwise cross-contaminate the board.
  | { type: "job.started"; job_id: string; node_id: string; project_id: string }
  | { type: "job.progress"; job_id: string; node_id: string; progress: number; project_id: string }
  | { type: "job.done"; job_id: string; node_id: string; artifact: string; project_id: string }
  | {
      type: "job.failed";
      job_id: string;
      node_id: string;
      error: string;
      suggestions?: string[];
      project_id: string;
    }
  | {
      type: "job.retrying";
      job_id: string;
      node_id: string;
      attempt: number;
      fallback?: OomFallback;
      project_id: string;
    }
  // The scheduler ended a job without running it because a cancel upstream
  // took its input (a stopped clip, and the timeline waiting on it). That
  // can land many renders after the cancel request returned, so nothing
  // else would refresh the board for it.
  | { type: "job.cancelled"; job_id: string; node_id: string; project_id: string }
  | { type: "project.compiled"; project_id: string; enqueued: number }
  // A checkpoint was approved — possibly from the CLI or MCP against the same
  // engine, which is why the desktop cannot treat its own approve call as the
  // only way this changes.
  | { type: "project.approved"; project_id: string; checkpoint: string }
  // An upload attached an artifact to a node: the board, the graph and the
  // canvas all go stale together.
  | { type: "project.asset"; project_id: string; node_id: string }
  | { type: "project.expanded"; project_id: string; scenes: string[] }
  | { type: "project.edited"; project_id: string; ops: number; summary: string }
  // An undo/redo or save point restore replaced the graph wholesale.
  | { type: "project.restored"; project_id: string; direction: string }
  | { type: "project.renamed"; project_id: string; title: string }
  // A post-completion hook failed — most often a screenplay the expander
  // could not apply. The job itself succeeded, so nothing else reports it.
  | { type: "project.error"; project_id: string; node_id: string; error: string }
  | { type: "project.deleted"; project_id: string }
  // done/total are bytes across the whole model, throttled to ~0.5s.
  | { type: "model.download.progress"; model: string; file: string; done: number; total: number }
  | { type: "model.download.done"; model: string }
  | { type: "model.download.failed"; model: string; error: string }
  | { type: "model.download.cancelled"; model: string }
  // A program setup (POST /programs/:id/setup), described in
  // docs/programs.md with the codes `phase` and `reason` take. done/total
  // are bytes while downloading and unpacking, throttled to ~0.5s, and each
  // phase is announced as it starts.
  | {
      type: "program.setup.progress";
      program: ProgramId;
      phase: SetupPhase;
      done: number;
      total: number;
      bytes_per_s: number | null;
    }
  | {
      type: "program.setup.done";
      program: ProgramId;
      /** Null for a pull on its own. */
      version: string | null;
      /** A path for FFmpeg; the server's address for a pull. */
      location: string;
      in_use: boolean;
      draws_text: boolean | null;
      /** A program that serves a model: the one it pulled, or null. */
      model?: string | null;
      /** ComfyUI: the graphics card its PyTorch found. */
      device?: string | null;
    }
  | { type: "program.setup.failed"; program: ProgramId; reason: SetupFailure; error: string }
  | { type: "program.setup.cancelled"; program: ProgramId }
  | { type: "program.removed"; program: ProgramId; freed_bytes: number }
  // LocalCut's copy of a server started, stopped or crashed.
  | { type: "program.server"; program: ProgramId; state: ServerState; reason: ServerReason | null };

/** A project's shape, portable — the engine writes and validates it; the
 * desktop only carries the document between the two routes and never reads
 * inside it. Opaque on purpose: the schema is the engine's to change. */
export type ProjectTemplate = Record<string, unknown>;

/** What importing a template produced, plus the two things the importer has
 * to see first: which cloud models it will spend money on, and how many
 * conditioning assets could not travel with the shape. */
export interface TemplateImport {
  project: Project;
  cloud_models: string[];
  dropped_assets: number;
}

/** One narration voice the installed pack holds.
 *
 * Every field except `name` is an id, not display copy: the engine sends
 * `language_code` (an espeak code) and `gender` (a bare token) and the
 * client labels them out of `i18n/en/voices.json`, the way status words are
 * labelled. `language_code` and `gender` are null for an id outside the
 * pack's `<language><gender>_name` scheme — the engine reports that rather
 * than guessing from a letter that happens to collide.
 *
 * `name` is derived from the id and is NOT unique: the shipped pack has
 * three Santas and two Alphas. `id` is the only identifier.
 */
export interface Voice {
  id: string;
  name: string;
  language_code: string | null;
  gender: string | null;
}

/** What the narration pack offers.
 *
 * `available` is the registry's answer for narration, not "are there files
 * on disk": a chain that narrates on another backend cannot honor a pick,
 * and it is false before the weights land too. Which of the two it is
 * belongs to the readiness surface. `default` is always a member of
 * `voices`, or null.
 */
export interface Voices {
  available: boolean;
  voices: Voice[];
  default: string | null;
  /** Whether voice cloning can run at all: the optional chatterbox runtime
   * imports in the engine AND is in the backend chain. Independent of
   * `available`, which is about the stock-voice pack: the two route to
   * different backends. Absent from an older engine, which is why callers
   * treat undefined as "do not offer it" rather than as true. */
  cloning?: boolean;
  /** Why `cloning` is false, as the engine's own sentence (it can quote an
   * import error, which no catalog could hold). Null when cloning can run;
   * absent from an older engine. */
  cloning_reason?: string | null;
}
