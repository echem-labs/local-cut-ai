/**
 * The problem report: what it gathers, what it takes out and the link it
 * becomes.
 *
 * The failures worth pinning are quiet ones. A home folder left in a path is
 * a user's name posted to a public tracker, which nobody notices until it is
 * there. A link one character too long opens a GitHub error page rather
 * than the form. A link cut through the middle of an emoji throws before
 * any page opens at all.
 */
import { describe, expect, it } from "vitest";

import type { NodeState, ProgramInfo, ProgramsReport, ShellFacts, SystemInfo } from "../api/types";
import {
  clip,
  ERROR_CAP,
  gatherReport,
  ISSUE_FIELDS,
  issueUrl,
  osName,
  redact,
  type ReportDraft,
  type ReportSnapshot,
  reportText,
  scrub,
  URL_LIMIT,
} from "./report";

const WINDOWS: ShellFacts = {
  platform: "win32",
  version: "10.0.26100",
  arch: "x64",
  distro: null,
  home: "C:\\Users\\Ada Byron",
  user: "Ada Byron",
};

const SYSTEM: SystemInfo = {
  hardware: {
    os: "windows",
    arch: "AMD64",
    ram_gb: 31.9,
    disk_free_gb: 412.5,
    gpus: [],
    primary_gpu: {
      vendor: "nvidia",
      name: "NVIDIA GeForce RTX 3060",
      vram_gb: 12,
      backend: "cuda",
      driver_version: "581.57",
    },
    tier: "A",
  },
  recommendations: [],
  backend_mode: "local",
  backends: {
    chain: ["comfyui", "local"],
    comfy_kinds_auto: true,
    tasks: [{ kind: "clip", backend: "comfyui", installed_models: ["ltx-video-2b"] }],
  },
};

const program = (overrides: Partial<ProgramInfo> & Pick<ProgramInfo, "id">): ProgramInfo => ({
  state: "ready",
  problem: null,
  source: "path",
  location: "",
  setting: `LOCALCUT_${overrides.id.toUpperCase()}`,
  version: null,
  checks: {},
  managed: null,
  setup: {
    available: true,
    unavailable_reason: null,
    takes_effect: true,
    version: null,
    url: null,
    download_bytes: null,
    install_bytes: null,
    job: null,
    last: null,
  },
  ...overrides,
});

const managed = (version: string, inUse = true) => ({
  location: "C:\\Users\\Ada Byron\\.localcut\\programs\\x",
  bytes: 1,
  version,
  current: true,
  in_use: inUse,
});

const PROGRAMS: ProgramsReport = {
  platform: "windows-x64",
  programs_dir: "C:\\Users\\Ada Byron\\.localcut\\programs",
  programs_bytes: 0,
  disk_free_bytes: 0,
  programs: [
    program({ id: "ffmpeg", source: "managed", version: "7.1.1", managed: managed("7.1.1") }),
    program({
      id: "ollama",
      source: "default",
      version: "0.40.6",
      checks: { server: "ollama", model: "llama3.2", model_present: true },
    }),
    program({ id: "comfyui", state: "missing", problem: "unreachable", source: "default" }),
  ],
};

const snapshot = (overrides: Partial<ReportSnapshot> = {}): ReportSnapshot => ({
  appVersion: "0.1.0",
  engineVersions: { engine_version: "0.1.0", api_version: 1 },
  remote: false,
  system: SYSTEM,
  programs: PROGRAMS,
  models: [],
  jobs: [],
  readiness: null,
  nodeFailures: {},
  projectTitles: [],
  ...overrides,
});

const node = (overrides: Partial<NodeState> = {}): NodeState => ({
  node_id: "s3.clip",
  status: "failed",
  progress: 0,
  error: null,
  artifact_hash: null,
  params: {},
  seed: 1,
  model: null,
  pinned: false,
  ...overrides,
});

/** The value of one issue-form field, read back out of a link the way
 * GitHub reads it. */
const fieldOf = (url: string, id: string): string | null => new URL(url).searchParams.get(id);

describe("taking the user out of the text", () => {
  it("replaces the home folder however its separators are written", () => {
    const who = { home: WINDOWS.home, user: WINDOWS.user };
    expect(redact("C:\\Users\\Ada Byron\\.localcut\\logs", who)).toBe("~\\.localcut\\logs");
    expect(redact("file:///C:/Users/Ada Byron/clip.mp4", who)).toBe("file:///~/clip.mp4");
    // A Python repr of a Windows path doubles every backslash.
    expect(redact("'C:\\\\Users\\\\Ada Byron\\\\x.json'", who)).toBe("'~\\\\x.json'");
    // Windows does not care about case. Neither do its paths in logs.
    expect(redact("c:\\users\\ada byron\\x", who)).toBe("~\\x");
  });

  it("does not take a longer name for the home folder", () => {
    // /home/al is a prefix of /home/alice. Matching it there would leave
    // "ice" behind, which is the user's name with three letters missing.
    const out = redact("/home/al/a and /home/alice/b", { home: "/home/al" });
    expect(out).toBe("~/a and ~/b");
    expect(out).not.toContain("ice");
  });

  it("ends a path at the full stop that ends a sentence", () => {
    expect(redact("Could not write /home/al.", { home: "/home/al" })).toBe("Could not write ~.");
  });

  it("takes out home folders the shell did not report, as a paired engine's are", () => {
    expect(redact("/home/gpubox/.localcut/models")).toBe("~/.localcut/models");
    expect(redact("/Users/grace/Library/Logs")).toBe("~/Library/Logs");
    expect(redact("D:\\Users\\grace\\x")).toBe("~\\x");
    expect(redact("C:/Users/grace/x")).toBe("~/x");
    expect(redact("/var/home/grace/x")).toBe("~/x");
    expect(redact("/mnt/c/Users/grace/x")).toBe("~/x");
  });

  it("leaves the profiles that name nobody", () => {
    expect(redact("C:\\Users\\Public\\Videos")).toBe("C:\\Users\\Public\\Videos");
    expect(redact("/Users/Shared/clips")).toBe("/Users/Shared/clips");
  });

  it("replaces the account name where it stands as a word", () => {
    const out = redact("Permission denied for ada on adaptive-cache", { user: "ada" });
    expect(out).toBe("Permission denied for ~ on adaptive-cache");
  });

  it("leaves account names that identify nobody and that errors use as words", () => {
    expect(redact("the user cancelled", { user: "user" })).toBe("the user cancelled");
  });
});

describe("keeping the user's own writing out", () => {
  it("removes project titles and the failed node's prompt from error text", () => {
    const report = gatherReport(
      {
        kind: "node",
        node: node({
          error: "ComfyUI rejected 'a fox runs through snow at dawn' for Winter Fox",
          params: { prompt: "a fox runs through snow at dawn", model: "ltx-video-2b" },
        }),
      },
      snapshot({ projectTitles: ["Winter Fox"] }),
      WINDOWS,
    );
    expect(report.error).not.toContain("fox runs");
    expect(report.error).not.toContain("Winter Fox");
    expect(report.error).toContain("ComfyUI rejected");
  });

  it("leaves short ids and model names alone", () => {
    // Prose has spaces and some length. A model id has neither. It is also
    // the most useful word in the error.
    expect(scrub("could not load ltx-video-2b", ["Fox"])).toBe("could not load ltx-video-2b");
  });
});

describe("what a report gathers", () => {
  it("names the versions, the computer and each program's origin", () => {
    const { setup, title, error, summary } = gatherReport({ kind: "general" }, snapshot(), WINDOWS);
    expect(title).toBe("");
    expect(error).toBe("");
    // The one field only the user can fill.
    expect(summary).toBe("");
    expect(setup.split("\n")).toEqual([
      "- App: 0.1.0",
      "- Engine: 0.1.0 (API v1), on this computer",
      "- OS: Windows 11 (10.0.26100), x64",
      "- GPU: NVIDIA GeForce RTX 3060, 12 GB, driver 581.57",
      "- RAM: 31.9 GB",
      "- Free disk: 412.5 GB",
      "- Tier: A, backends: comfyui, local",
      "- FFmpeg: 7.1.1, LocalCut's copy",
      "- Ollama: 0.40.6, your own, at its usual address, script model llama3.2 installed",
      "- ComfyUI: not found",
    ]);
  });

  it("says which computer the hardware belongs to when the engine is paired", () => {
    const { setup } = gatherReport({ kind: "general" }, snapshot({ remote: true }), WINDOWS);
    expect(setup).toContain("- Engine: 0.1.0 (API v1), on a paired computer");
    expect(setup).toContain("- Engine computer: windows, AMD64");
  });

  it("says what it could not learn instead of leaving it out", () => {
    const { setup } = gatherReport(
      { kind: "engine", error: null },
      snapshot({ engineVersions: null, system: null, programs: null }),
      null,
    );
    expect(setup.split("\n")).toEqual([
      "- App: 0.1.0",
      "- Engine: not connected, on this computer",
      "- Hardware: unknown (the engine has not answered)",
      "- Programs: unknown (the engine has not answered)",
    ]);
  });

  it("reports a failed setup with its reason and the error, minus the home folder", () => {
    const failed = program({
      id: "comfyui",
      state: "missing",
      setup: {
        ...program({ id: "comfyui" }).setup,
        last: {
          job: "j1",
          outcome: "failed",
          reason: "download_failed",
          error: "could not write C:\\Users\\Ada Byron\\.localcut\\programs\\comfyui.part",
          build: "older_drivers",
        },
      },
    });
    const report = gatherReport({ kind: "program", program: failed }, snapshot(), WINDOWS);
    expect(report.title).toBe("ComfyUI setup failed: download_failed");
    expect(report.failed).toBe("Setting up ComfyUI, older_drivers build (download_failed)");
    expect(report.error).toBe("could not write ~\\.localcut\\programs\\comfyui.part");
    expect(report.setup).not.toContain("Ada");
  });

  it("names what the failed stage had to work with", () => {
    const report = gatherReport(
      { kind: "node", node: node({ error: "CUDA out of memory" }) },
      snapshot({
        models: [
          { id: "wan-2.1-1.3b", task: "video.i2v", downloaded: true },
          { id: "ltx-video-2b", task: "video.i2v", downloaded: true },
          { id: "hunyuan-13b", task: "video.i2v", downloaded: false },
          { id: "sdxl", task: "image.gen", downloaded: true },
        ] as never,
        jobs: [
          {
            id: "j1",
            project_id: "p",
            status: "failed",
            progress: 0,
            error: "CUDA out of memory",
            created_at: 2,
            started_at: 2,
            finished_at: 3,
            model: "ltx-video-2b",
            spec: { node_id: "s3.clip", kind: "clip" },
          },
        ],
        readiness: [
          { kind: "clip", model: null, backend: "comfyui", verdict: "ready", reason: "ok", data: {}, fix: null },
        ],
      }),
      WINDOWS,
    );
    expect(report.title).toBe("A scene's video failed");
    expect(report.failed).toBe("A scene's video (s3.clip)");
    expect(report.error).toBe("CUDA out of memory");
    const lines = report.setup.split("\n");
    expect(lines).toContain("- Models installed for this stage: ltx-video-2b, wan-2.1-1.3b");
    expect(lines).toContain("- Model it ran with: ltx-video-2b");
    expect(lines).toContain("- Runs on: comfyui");
    expect(lines).toContain("- Readiness: ready (ok)");
  });

  it("carries the engine's last words when it crashed", () => {
    const report = gatherReport(
      {
        kind: "crash",
        crash: {
          code: 1,
          signal: null,
          tail: ["Traceback (most recent call last):", '  File "/home/ada/x.py"', "OSError: boom"],
          at: "2026-12-23T10:00:00Z",
        },
      },
      snapshot(),
      { ...WINDOWS, platform: "linux", home: "/home/ada", user: "ada", distro: "Ubuntu 26.04 LTS" },
    );
    expect(report.failed).toBe("The engine stopped with exit code 1 at 2026-12-23T10:00:00Z");
    expect(report.error).toBe('Traceback (most recent call last):\n  File "~/x.py"\nOSError: boom');
  });

  it("cuts a long error in the middle and says so", () => {
    const long = `first line\n${"x".repeat(ERROR_CAP * 2)}\nOSError: the last line`;
    const report = gatherReport({ kind: "engine", error: long }, snapshot(), WINDOWS);
    expect(report.error.length).toBeLessThan(ERROR_CAP + 100);
    expect(report.error.startsWith("first line")).toBe(true);
    expect(report.error.endsWith("OSError: the last line")).toBe(true);
    expect(report.error).toMatch(/\[\.\.\. \d+ characters cut \.\.\.\]/);
  });
});

describe("naming the operating system", () => {
  it.each([
    [{ platform: "win32", version: "10.0.19045" }, "Windows 10 (10.0.19045)"],
    [{ platform: "win32", version: "10.0.22631" }, "Windows 11 (10.0.22631)"],
    [{ platform: "darwin", version: "15.2" }, "macOS 15.2"],
    [{ platform: "linux", version: "6.8.0", distro: "Fedora Linux 43" }, "Fedora Linux 43 (Linux 6.8.0)"],
    [{ platform: "linux", version: "6.8.0" }, "Linux 6.8.0"],
  ])("%o reads as %s", (facts, expected) => {
    expect(osName({ arch: "x64", distro: null, home: null, user: null, ...facts })).toBe(expected);
  });
});

describe("the link that opens the form", () => {
  const draft = (overrides: Partial<ReportDraft> = {}): ReportDraft => ({
    title: "Export stops",
    summary: "I pressed Create final video",
    failed: "Exporting the video (export)",
    error: "ffmpeg exited 1",
    setup: "- App: 0.1.0",
    ...overrides,
  });

  it("fills each form field by its id", () => {
    const { url, shortened } = issueUrl(draft());
    expect(url.startsWith("https://github.com/echem-labs/local-cut-ai/issues/new?")).toBe(true);
    expect(fieldOf(url, "template")).toBe("problem.yml");
    expect(fieldOf(url, "title")).toBe("Export stops");
    expect(fieldOf(url, ISSUE_FIELDS.summary)).toBe("I pressed Create final video");
    expect(fieldOf(url, ISSUE_FIELDS.failed)).toBe("Exporting the video (export)");
    expect(fieldOf(url, ISSUE_FIELDS.error)).toBe("ffmpeg exited 1");
    expect(fieldOf(url, ISSUE_FIELDS.setup)).toBe("- App: 0.1.0");
    expect(shortened).toEqual([]);
    // Spaces as %20: `+` is a form convention, not a space in every reader.
    expect(url).not.toContain("+");
  });

  it("leaves out a field that is empty, so the form's own default shows", () => {
    const { url } = issueUrl(draft({ title: "  ", failed: "" }));
    expect(fieldOf(url, "title")).toBeNull();
    expect(fieldOf(url, ISSUE_FIELDS.failed)).toBeNull();
  });

  it("stays under the limit by cutting the error first, with a visible mark", () => {
    const error = `head of the error\n${"line of a traceback\n".repeat(600)}OSError: the end`;
    const { url, shortened } = issueUrl(draft({ error }));
    expect(url.length).toBeLessThanOrEqual(URL_LIMIT);
    // Close to it, too. A search that gave up early would cut more than it
    // had to. What it cut is what someone needed.
    expect(url.length).toBeGreaterThan(URL_LIMIT - 200);
    expect(shortened).toEqual(["error"]);
    const sent = fieldOf(url, ISSUE_FIELDS.error)!;
    expect(sent.startsWith("head of the error")).toBe(true);
    expect(sent.endsWith("OSError: the end")).toBe(true);
    expect(sent).toMatch(/\[\.\.\. \d+ characters cut \.\.\.\]/);
    // The user's own words are untouched.
    expect(fieldOf(url, ISSUE_FIELDS.summary)).toBe("I pressed Create final video");
  });

  it("measures the address encoded, which is what the limit is on", () => {
    // Every newline costs three characters once encoded. Measuring the raw
    // text would let this through at about three times the limit.
    const { url } = issueUrl(draft({ error: "\n".repeat(5000) + "x" }));
    expect(url.length).toBeLessThanOrEqual(URL_LIMIT);
  });

  it("never cuts through the middle of an emoji", () => {
    // A lone surrogate makes encodeURIComponent throw, taking the button with it.
    const error = "🎬".repeat(4000);
    expect(() => issueUrl(draft({ error }))).not.toThrow();
    expect(issueUrl(draft({ error })).url.length).toBeLessThanOrEqual(URL_LIMIT);
  });

  it("cuts the user's words only once everything gathered is down to its mark", () => {
    const { url, shortened } = issueUrl(
      draft({ error: "e".repeat(9000), setup: "s".repeat(9000), summary: "u".repeat(9000) }),
    );
    expect(url.length).toBeLessThanOrEqual(URL_LIMIT);
    expect(shortened).toEqual(["error", "setup", "summary"]);
  });
});

describe("cutting text to fit", () => {
  it("keeps a third from the front and the rest from the back", () => {
    const out = clip("a".repeat(30) + "b".repeat(30) + "c".repeat(30), 30);
    const [head, marker, tail] = out.split("\n");
    expect(head).toBe("a".repeat(10));
    expect(marker).toBe("[... 60 characters cut ...]");
    expect(tail).toBe("c".repeat(20));
  });

  it("returns text that fits unchanged", () => {
    expect(clip("short", 10)).toBe("short");
  });
});

describe("the text Copy puts on the clipboard", () => {
  it("carries every field under the form's headings, the error fenced", () => {
    const text = reportText({
      title: "Export stops",
      summary: "",
      failed: "Exporting the video (export)",
      error: "uses ``` inside",
      setup: "- App: 0.1.0",
    });
    expect(text).toBe(
      [
        "Export stops",
        "",
        "### What were you doing?",
        "",
        "(not filled in)",
        "",
        "### What failed",
        "",
        "Exporting the video (export)",
        "",
        "### Error text",
        "",
        "````text",
        "uses ``` inside",
        "````",
        "",
        "### Your setup",
        "",
        "- App: 0.1.0",
        "",
      ].join("\n"),
    );
  });
});
