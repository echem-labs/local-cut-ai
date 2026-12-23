/**
 * A problem report: what the "Report a problem" dialog fills in, how it
 * takes the user's own folder and name out of it and the GitHub link it
 * becomes.
 *
 * Nothing here sends anything. The app's promise is that it goes online only
 * when asked, so the report is text the user reads and edits. The only thing
 * that leaves the machine is a browser tab they open themselves with that
 * text in its address. Every fact below is one the app already holds:
 * `/system`, `/programs`, `/readiness`, the board and the job list over
 * HTTP, plus the OS version, home folder and account name from the shell.
 *
 * The GitHub side is `.github/ISSUE_TEMPLATE/problem.yml`, an issue form
 * whose field ids the link fills by query parameter. Those ids are written
 * here and there with no build step between the two, so
 * `report.contract.test.ts` reads the YAML and holds the two sets equal.
 */
import type {
  EngineCrash,
  Job,
  ModelRow,
  NodeState,
  ProgramInfo,
  ProgramsReport,
  ReadinessRow,
  ShellFacts,
  SystemInfo,
} from "../api/types";
import { m, t, type MessageKey } from "../i18n";
import { modelThatFailed } from "./oom";
import { PROGRAM_ORDER, programName } from "./programs";

export const REPO_URL = __HOMEPAGE__;
export const ISSUE_TEMPLATE = "problem.yml";
export const DISCORD_URL = "https://discord.gg/S9D622xMqr";
export const QA_URL = `${REPO_URL}/discussions/categories/q-a`;
export const SHOW_AND_TELL_URL = `${REPO_URL}/discussions/categories/show-and-tell`;

/** The issue form's field ids, by the draft field each one carries. */
export const ISSUE_FIELDS = {
  summary: "what-happened",
  failed: "what-failed",
  error: "error-text",
  setup: "setup",
} as const;

/**
 * The longest link "Open on GitHub" builds.
 *
 * GitHub answers 414 somewhere past 8 KB of address. A browser handed a
 * longer one by the OS may cut it before GitHub sees it. 7000 leaves room
 * for both without a number anyone has to trust to the byte.
 */
export const URL_LIMIT = 7000;

/** How much error text the dialog shows before it cuts the middle out.
 * Encoded, newlines and spaces cost three characters each, so this is
 * about the most a link can carry next to the setup list. */
export const ERROR_CAP = 3000;

/** Where the dialog was opened from and what it is reporting. */
export type ReportContext =
  | { kind: "general" }
  /** A setup in Settings > Programs or the first-run step that failed. */
  | { kind: "program"; program: ProgramInfo }
  /** A render stage whose node failed. */
  | { kind: "node"; node: NodeState }
  /** The engine is not answering, for a reason the shell put in words. */
  | { kind: "engine"; error: string | null }
  /** The engine exited without being asked to. */
  | { kind: "crash"; crash: EngineCrash };

/** The report as the dialog shows it, field by field. */
export interface ReportDraft {
  title: string;
  summary: string;
  failed: string;
  error: string;
  setup: string;
}

export type ReportField = keyof ReportDraft;

/** The store's facts a report reads, taken once when the dialog opens so
 * nothing the app does afterwards rewrites what the user is editing. */
export interface ReportSnapshot {
  appVersion: string;
  engineVersions: { engine_version: string; api_version: number } | null;
  remote: boolean;
  system: SystemInfo | null;
  programs: ProgramsReport | null;
  models: ModelRow[];
  jobs: Job[];
  readiness: ReadinessRow[] | null;
  nodeFailures: Record<string, { error: string }>;
  /** Every project title the app knows, to be kept OUT of the report. */
  projectTitles: string[];
}

/* -------------------------------------------------------- redaction -- */

/** Whose paths to take out: the shell's answer, or nothing when there is
 * no shell to ask. The patterns below still apply then. */
export interface Identity {
  home?: string | null;
  user?: string | null;
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One or more of either slash, which covers the doubled backslash a
 * Python repr or a JSON string writes for one. */
const SEP = String.raw`[\\/]+`;

/** Where a path segment has ended: at a separator, at something a name
 * cannot hold, or at a full stop that ends a sentence. Without it a home of
 * `/home/al` would also match inside `/home/alice`. */
const SEGMENT_END = String.raw`(?=$|[\\/\s"'<>|:*?,;)\]}]|\.(?:\s|$))`;

/** One path segment of a home folder somebody else's machine reported, as
 * the paired engine's paths are. */
const NAME = String.raw`[^\\/\s"'<>|:*?]+`;

/** Home folders by their usual shape, on any machine: Windows, then Linux
 * and macOS, Fedora Atomic's `/var/home` and WSL's view of a Windows
 * profile. Windows first, because `C:/Users/ada` written with forward
 * slashes also has the macOS shape inside it. Taking that half would leave
 * `C:~`. The shared and public profiles name nobody and stay. */
const HOME_SHAPES = [
  new RegExp(
    String.raw`\b[A-Za-z]:${SEP}(?:Users|Documents and Settings)${SEP}(?!(?:Public|Default|All Users)${SEGMENT_END})${NAME}`,
    "gi",
  ),
  new RegExp(String.raw`(?:/var|/mnt/[a-zA-Z])?/(?:home|Users)/(?!Shared${SEGMENT_END})${NAME}`, "g"),
];

/** Account names that identify nobody and that are also words an error
 * message uses: replacing "user" in "user cancelled" protects no one and
 * makes the report harder to read. */
const GENERIC_ACCOUNTS = new Set([
  "admin",
  "administrator",
  "default",
  "dev",
  "guest",
  "owner",
  "pc",
  "root",
  "test",
  "user",
]);

/**
 * The text with the user's home folder and account name replaced by `~`.
 *
 * The home folder first and exactly, in any spelling of its separators, so
 * `C:\Users\Ada Byron\.localcut` becomes `~\.localcut` even with the space
 * in it. Then any other path shaped like a home folder, which is how a
 * paired engine's own paths come out. Then the name on its own, wherever it
 * stands as a whole word.
 */
export function redact(text: string, who: Identity = {}): string {
  let out = text;
  const home = who.home?.trim();
  const segments = home ? home.split(/[\\/]+/).filter(Boolean) : [];
  if (home && segments.length > 0) {
    const windows = /^[A-Za-z]:/.test(home);
    const lead = windows ? "" : SEP;
    const pattern = `${lead}${segments.map(escapeRegex).join(SEP)}${SEGMENT_END}`;
    out = out.replace(new RegExp(pattern, windows ? "gi" : "g"), "~");
  }
  for (const shape of HOME_SHAPES) out = out.replace(shape, "~");
  const user = who.user?.trim();
  if (user && user.length >= 2 && !GENERIC_ACCOUNTS.has(user.toLowerCase())) {
    const word = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegex(user)}(?![\\p{L}\\p{N}_])`, "giu");
    out = out.replace(word, "~");
  }
  return out;
}

/**
 * The text with the user's own writing taken out: project titles and the
 * prompts and narration of the node that failed. An error can quote what it
 * was asked to render. The report promises to carry none of that unless the
 * user types it in.
 */
export function scrub(text: string, secrets: readonly string[]): string {
  const unique = [...new Set(secrets.map((secret) => secret.trim()))]
    .filter((secret) => secret.length >= 4)
    // Longest first, so a title that contains another is removed whole.
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const secret of unique) {
    const word = new RegExp(
      `(?<![\\p{L}\\p{N}_])${escapeRegex(secret)}(?![\\p{L}\\p{N}_])`,
      "giu",
    );
    out = out.replace(word, t("report.removed"));
  }
  return out;
}

/** The free text in a node's params, at any depth: a prompt, a narration
 * line, a screenplay's scenes. Strings with a space and some length, which
 * is what prose looks like and model ids and enum values do not. */
export function contentOf(value: unknown, depth = 0): string[] {
  if (depth > 6) return [];
  if (typeof value === "string") return /\s/.test(value.trim()) && value.length >= 12 ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((item) => contentOf(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.values(value).flatMap((item) => contentOf(item, depth + 1));
  }
  return [];
}

/* ---------------------------------------------------------- cutting -- */

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/** The first `count` code units, never ending on half of a pair: a lone
 * surrogate makes `encodeURIComponent` throw, taking the link with it. */
function headOf(text: string, count: number): string {
  let end = Math.max(0, Math.min(count, text.length));
  if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

/** The last `count` code units, never starting on half of a pair. */
function tailOf(text: string, count: number): string {
  let start = Math.max(0, text.length - Math.max(0, count));
  if (start < text.length && isLowSurrogate(text.charCodeAt(start))) start += 1;
  return text.slice(start);
}

/**
 * `text` kept to about `keep` characters, the cut marked where it was made.
 *
 * The start and the end survive and the middle goes. A setup error says
 * what it was doing in its first line. A traceback says what went wrong in
 * its last. So a third comes from the front and the rest from the back.
 */
export function clip(text: string, keep: number): string {
  if (text.length <= keep) return text;
  const head = headOf(text, Math.floor(keep / 3));
  const tail = tailOf(text, keep - head.length);
  const marker = t("report.cut", { count: text.length - head.length - tail.length });
  return [head, marker, tail].filter(Boolean).join("\n");
}

/* --------------------------------------------------------- gathering -- */

/** A node id's last segment without its take number: `s3.clip2` is a clip,
 * `voiceover` is a quick tool's own node. */
const tailOfId = (nodeId: string): string =>
  nodeId.slice(nodeId.lastIndexOf(".") + 1).replace(/\d+$/, "");

/** The model tasks that can serve a node, by that last segment. */
const TASKS_OF: Readonly<Record<string, readonly string[]>> = {
  script: ["text.llm"],
  metadata: ["text.llm"],
  keyframe: ["image.gen"],
  image: ["image.gen"],
  thumbnail: ["image.gen"],
  clip: ["video.i2v", "video.t2v"],
  narration: ["speech.tts"],
  voiceover: ["speech.tts"],
  music: ["music.gen"],
  captions: ["transcribe"],
};

/** Quick-tool node ids that are not their own node kind. */
const KIND_OF: Readonly<Record<string, string>> = { image: "keyframe", voiceover: "narration" };

/** The node kind, as the newest job for it recorded, which is the engine's
 * own word for it. */
function kindOf(nodeId: string, jobs: readonly Job[]): string {
  const newest = jobs
    .filter((job) => job.spec?.node_id === nodeId && job.spec.kind)
    .reduce<Job | null>((best, job) => (!best || job.created_at > best.created_at ? job : best), null);
  const tail = tailOfId(nodeId);
  return newest?.spec.kind ?? KIND_OF[tail] ?? tail;
}

const stageName = (nodeId: string): string => {
  const tail = tailOfId(nodeId);
  return (m().report.stages as Record<string, string>)[tail] ?? tail;
};

/** "Windows 11 (10.0.26100)", "macOS 15.2", "Ubuntu 26.04 LTS (Linux 6.8.0)". */
export function osName(facts: ShellFacts): string {
  const { platform, version } = facts;
  if (platform === "win32") {
    const [major, , build] = version.split(".");
    const key =
      major === "10" && Number(build) >= 22000
        ? "report.os.windows11"
        : major === "10"
          ? "report.os.windows10"
          : "report.os.windows";
    return t(key, { version });
  }
  if (platform === "darwin") return t("report.os.macos", { version });
  if (platform === "linux") {
    return facts.distro
      ? t("report.os.linuxDistro", { distro: facts.distro, version })
      : t("report.os.linux", { version });
  }
  return t("report.os.other", { platform, version });
}

/** One program as a line: its version, whose copy it is and whatever about
 * it would change the answer to "why did this fail". */
export function programLine(program: ProgramInfo): string {
  const unknown = t("report.unknown");
  const parts: string[] = [];
  if (program.state === "missing") {
    parts.push(t("report.programs.missing"));
  } else {
    parts.push(program.version ?? unknown);
    if (program.source === "managed") {
      parts.push(
        program.managed?.build
          ? t("report.programs.managedBuild", { build: program.managed.build })
          : t("report.programs.managed"),
      );
    } else {
      const where = t(`report.sources.${program.source}` as MessageKey, {
        setting: program.setting,
      });
      parts.push(t("report.programs.own", { where }));
    }
    if (program.state === "broken") {
      parts.push(t("report.programs.broken", { problem: program.problem ?? unknown }));
    }
  }
  const managed = program.managed;
  if (managed && program.source !== "managed" && !managed.in_use) {
    parts.push(t("report.programs.managedUnused", { version: managed.version ?? unknown }));
  }
  if (managed?.server?.state === "crashed") {
    parts.push(t("report.programs.serverCrashed", { reason: managed.server.reason ?? unknown }));
  }
  if (program.checks.model && typeof program.checks.model_present === "boolean") {
    parts.push(
      t(program.checks.model_present ? "report.programs.modelPresent" : "report.programs.modelMissing", {
        model: program.checks.model,
      }),
    );
  }
  if (program.checks.draws_text === false) parts.push(t("report.programs.noText"));
  return t("report.lines.program", { name: programName(program.id), state: parts.join(", ") });
}

/** What the stage that failed had to work with: the models installed for
 * it, the one it ran with, what serves it and what readiness said. */
function stageLines(node: NodeState, snapshot: ReportSnapshot): string[] {
  const id = node.node_id;
  const tasks = TASKS_OF[tailOfId(id)] ?? [];
  const lines: string[] = [];
  if (tasks.length > 0) {
    const installed = snapshot.models
      .filter((row) => tasks.includes(row.task) && row.downloaded)
      .map((row) => row.id)
      .sort();
    lines.push(
      t("report.lines.stageModels", {
        models: installed.length > 0 ? installed.join(", ") : t("report.none"),
      }),
    );
  }
  const used = modelThatFailed(id, snapshot.jobs, node);
  if (used) lines.push(t("report.lines.modelUsed", { model: used }));
  const kind = kindOf(id, snapshot.jobs);
  const backend = snapshot.system?.backends?.tasks.find((task) => task.kind === kind)?.backend;
  if (backend) lines.push(t("report.lines.stageBackend", { backend }));
  const row = snapshot.readiness?.find((entry) => entry.kind === kind);
  if (row) lines.push(t("report.lines.readiness", { verdict: row.verdict, reason: row.reason }));
  return lines;
}

/** The setup list: one fact a line, unknowns said as unknown. */
function setupLines(
  context: ReportContext,
  snapshot: ReportSnapshot,
  facts: ShellFacts | null,
): string[] {
  const lines = [t("report.lines.app", { version: snapshot.appVersion })];
  const where = t(snapshot.remote ? "report.lines.remote" : "report.lines.local");
  const versions = snapshot.engineVersions;
  lines.push(
    versions
      ? t("report.lines.engine", {
          version: versions.engine_version,
          api: versions.api_version,
          where,
        })
      : t("report.lines.engineUnknown", { where }),
  );
  const hardware = snapshot.system?.hardware ?? null;
  if (facts) {
    lines.push(t("report.lines.os", { os: osName(facts), arch: facts.arch }));
    // A paired engine is another computer. Its GPU and RAM below are that
    // computer's, so say which one they belong to.
    if (snapshot.remote && hardware) {
      lines.push(t("report.lines.engineMachine", { os: hardware.os, arch: hardware.arch }));
    }
  } else if (hardware) {
    lines.push(t("report.lines.osFromEngine", { os: hardware.os, arch: hardware.arch }));
  }
  if (hardware && snapshot.system) {
    const gpu = hardware.primary_gpu ?? hardware.gpus[0] ?? null;
    lines.push(
      !gpu
        ? t("report.lines.noGpu")
        : gpu.driver_version
          ? t("report.lines.gpu", { name: gpu.name, vram: gpu.vram_gb, driver: gpu.driver_version })
          : t("report.lines.gpuNoDriver", { name: gpu.name, vram: gpu.vram_gb }),
    );
    lines.push(t("report.lines.ram", { ram: hardware.ram_gb }));
    lines.push(t("report.lines.disk", { disk: hardware.disk_free_gb }));
    lines.push(
      t("report.lines.tier", {
        tier: hardware.tier,
        backends: snapshot.system.backends?.chain.join(", ") ?? snapshot.system.backend_mode,
      }),
    );
  } else {
    lines.push(t("report.lines.hardwareUnknown"));
  }
  if (snapshot.programs) {
    for (const id of PROGRAM_ORDER) {
      const row = snapshot.programs.programs.find((program) => program.id === id);
      if (row) lines.push(programLine(row));
    }
  } else {
    lines.push(t("report.lines.programsUnknown"));
  }
  if (context.kind === "node") lines.push(...stageLines(context.node, snapshot));
  return lines;
}

/** The title, the failure line and the error text a context supplies. */
function describe(
  context: ReportContext,
  snapshot: ReportSnapshot,
): { title: string; failed: string; error: string } {
  switch (context.kind) {
    case "general":
      return { title: "", failed: "", error: "" };
    case "program": {
      const { program } = context;
      const name = programName(program.id);
      const last = program.setup.last;
      const reason = last?.reason ?? program.problem ?? t("report.unknown");
      const build = last?.build ?? null;
      const error = [last?.error, program.managed?.server?.error]
        .filter((line): line is string => Boolean(line))
        .join("\n");
      return {
        title: t("report.titles.program", { name, reason }),
        failed: build
          ? t("report.failed.programBuild", { name, build, reason })
          : t("report.failed.program", { name, reason }),
        error,
      };
    }
    case "node": {
      const { node } = context;
      const stage = stageName(node.node_id);
      return {
        title: t("report.titles.node", { stage }),
        failed: t("report.failed.node", { stage, node: node.node_id }),
        error: node.error ?? snapshot.nodeFailures[node.node_id]?.error ?? "",
      };
    }
    case "engine":
      return {
        title: t("report.titles.engine"),
        failed: t("report.failed.engine"),
        error: context.error ?? "",
      };
    case "crash": {
      const { crash } = context;
      return {
        title: t("report.titles.crash"),
        failed: crash.signal
          ? t("report.failed.crashSignal", { signal: crash.signal, at: crash.at })
          : t("report.failed.crashCode", { code: String(crash.code), at: crash.at }),
        error: crash.tail.join("\n"),
      };
    }
  }
}

/**
 * The report, filled in and cleaned, ready to show.
 *
 * Everything gathered goes through the same two passes before the user sees
 * it: the user's own writing out, then their folder and name. The summary
 * is the one field left empty, because only they know what they were doing.
 */
export function gatherReport(
  context: ReportContext,
  snapshot: ReportSnapshot,
  facts: ShellFacts | null,
): ReportDraft {
  const who = { home: facts?.home, user: facts?.user };
  const secrets = [
    ...snapshot.projectTitles,
    ...(context.kind === "node" ? contentOf(context.node.params) : []),
  ];
  const clean = (text: string): string => redact(scrub(text, secrets), who);
  const { title, failed, error } = describe(context, snapshot);
  return {
    title: clean(title),
    summary: "",
    failed: clean(failed),
    error: clip(clean(error), ERROR_CAP),
    setup: clean(
      setupLines(context, snapshot, facts)
        .map((line) => `- ${line}`)
        .join("\n"),
    ),
  };
}

/* ------------------------------------------------------ the outputs -- */

/** The order fields give up characters when the link is too long. The
 * error goes first, as the longest and the one Copy still carries whole.
 * The setup list follows, then the user's own description. The two short
 * lines that name the problem go last. */
const SHORTEN_ORDER: readonly ReportField[] = ["error", "setup", "summary", "failed", "title"];

const FORM_ORDER = ["summary", "failed", "error", "setup"] as const;

function buildUrl(draft: ReportDraft): string {
  const params: [string, string][] = [["template", ISSUE_TEMPLATE]];
  if (draft.title.trim()) params.push(["title", draft.title.trim()]);
  for (const field of FORM_ORDER) {
    const value = draft[field].trim();
    if (value) params.push([ISSUE_FIELDS[field], value]);
  }
  // encodeURIComponent rather than URLSearchParams: a space as `+` is a
  // form convention. `%20` means a space to every reader of a query.
  const query = params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
  return `${REPO_URL}/issues/new?${query}`;
}

const cutTitle = (title: string, keep: number): string => `${headOf(title, keep)}...`;

/**
 * The prefilled issue form's address, no longer than `limit`.
 *
 * Measured encoded, since that is what the limit is on. A field that has to
 * give way is cut by binary search to the most that still fits. It is named
 * in `shortened` so the dialog can say the link carries less than Copy.
 */
export function issueUrl(
  draft: ReportDraft,
  limit: number = URL_LIMIT,
): { url: string; shortened: ReportField[] } {
  let current = { ...draft };
  const shortened: ReportField[] = [];
  for (const field of SHORTEN_ORDER) {
    if (buildUrl(current).length <= limit) break;
    const full = current[field].trim();
    if (!full) continue;
    const cut = (keep: number): string => (field === "title" ? cutTitle(full, keep) : clip(full, keep));
    let low = 0;
    let high = full.length - 1;
    let best = 0;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (buildUrl({ ...current, [field]: cut(middle) }).length <= limit) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    current = { ...current, [field]: cut(best) };
    shortened.push(field);
  }
  return { url: buildUrl(current), shortened };
}

/** A fence longer than any run of backticks inside, so error text that
 * quotes markdown cannot close its own block. */
function fenced(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

/** The whole report as markdown, for Copy: the same fields as the link,
 * uncut, under the headings the issue form uses. */
export function reportText(draft: ReportDraft): string {
  const section = (label: string, body: string): string => `### ${label}\n\n${body}`;
  const parts: string[] = [];
  if (draft.title.trim()) parts.push(draft.title.trim());
  parts.push(section(t("report.fields.summary"), draft.summary.trim() || t("report.notFilled")));
  if (draft.failed.trim()) parts.push(section(t("report.fields.failed"), draft.failed.trim()));
  if (draft.error.trim()) parts.push(section(t("report.fields.error"), fenced(draft.error.trim())));
  if (draft.setup.trim()) parts.push(section(t("report.fields.setup"), draft.setup.trim()));
  return `${parts.join("\n\n")}\n`;
}
