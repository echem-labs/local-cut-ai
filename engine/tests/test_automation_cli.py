"""Driving a real engine from the command line.

Phase 3's "CLI automation on the headless engine". These run against an
actual uvicorn server on a real socket rather than an ASGI transport, because
the thing under test IS the client half: base urls, bearer headers, status
codes, streamed downloads and exit statuses are exactly what an in-process
shortcut would paper over.

The mock backend renders instantly, so `create` -> `render` -> `export`
completes here in about a second — which makes this the Phase 0 exit
criterion ("a watchable video from one prompt, unattended") expressed as the
automation contract a script actually depends on.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

import httpx
import pytest

from conftest import free_port, serve_engine

from localcut_engine import automation, cli
from localcut_engine.backends.mock import MockBackend
from localcut_engine.graph.model import NodeKind

TOKEN = "automation-token"


@pytest.fixture
def engine(tmp_path):
    with serve_engine(tmp_path, TOKEN) as url:
        yield url


@contextlib.contextmanager
def gate_opened(gate: threading.Event):
    """Open `gate` on the way out, so whatever still waits at it finishes
    and the engine can shut down."""
    try:
        yield
    finally:
        gate.set()


def run(engine_url: str, *args: str, token: str = TOKEN) -> int:
    """`localcut <args>` against the test engine."""
    return cli.main([*args, "--engine", engine_url, "--token", token])


def json_out(capsys) -> object:
    return json.loads(capsys.readouterr().out)


# -- the round trip a script actually runs -----------------------------------


def test_a_prompt_becomes_a_rendered_file_without_a_ui(engine, capsys, tmp_path):
    """The whole point of the automation surface, in the order a CI job would
    do it. Every step is a separate process invocation in real use, which is
    why each one has to be usable from the id the previous one printed."""
    assert run(engine, "create", "a short film about tides", "--json") == 0
    project_id = json_out(capsys)["id"]

    assert run(engine, "render", project_id, "--timeout", "120", "--json") == 0
    assert json_out(capsys)["failed"] == []

    out = tmp_path / "cut.mp4"
    assert run(engine, "export", project_id, "--out", str(out), "--json") == 0

    assert out.is_file()
    assert out.stat().st_size > 0
    assert json_out(capsys)["bytes"] == out.stat().st_size


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
def test_with_ffmpeg_and_no_models_the_cut_is_a_video_that_plays(tmp_path, capsys):
    """The same trip with ffmpeg installed and no models downloaded. Assembly
    is real and everything it assembles is a mock placeholder, so those
    placeholders have to be media ffmpeg can cut together. Narration decides
    it: each scene runs as long as its narration, so a narration ffmpeg
    cannot decode stops the timeline and leaves no cut at all."""
    with serve_engine(tmp_path / "engine", TOKEN, backend="ffmpeg,mock") as engine:
        assert run(engine, "create", "a short film about tides", "--duration", "5", "--json") == 0
        project_id = json_out(capsys)["id"]

        status = run(engine, "render", project_id, "--timeout", "300", "--json")
        assert json_out(capsys)["failed"] == []
        assert status == 0

        cut = tmp_path / "cut.mp4"
        assert run(engine, "export", project_id, "--out", str(cut), "--json") == 0

    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,width,height,duration:format=duration",
            "-of",
            "json",
            str(cut),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    media = json.loads(probe.stdout)
    streams = {stream["codec_type"]: stream for stream in media["streams"]}
    assert sorted(streams) == ["audio", "video"]
    assert (streams["video"]["width"], streams["video"]["height"]) == (1080, 1920)
    # The soundtrack runs under the whole picture rather than stopping short.
    length = float(media["format"]["duration"])
    assert float(streams["audio"]["duration"]) == pytest.approx(length, abs=0.5)
    # Every frame decodes, not only the header ffprobe reads.
    decode = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(cut), "-f", "null", "-"],
        capture_output=True,
        text=True,
    )
    assert (decode.returncode, decode.stderr) == (0, "")


def test_a_project_is_listed_once_it_exists(engine, capsys):
    run(engine, "create", "listed", "--json")
    project_id = json_out(capsys)["id"]

    assert run(engine, "projects", "--json") == 0

    assert [row["id"] for row in json_out(capsys)] == [project_id]


def test_render_reports_nothing_left_outstanding(engine, capsys):
    """`--no-wait` is for a script that wants to enqueue and come back."""
    run(engine, "create", "queued", "--json")
    project_id = json_out(capsys)["id"]

    assert run(engine, "render", project_id, "--no-wait", "--json") == 0

    assert "pending" in json_out(capsys)


# -- what reaches the terminal -----------------------------------------------


def localcut(engine_url: str, *args: str) -> subprocess.CompletedProcess[str]:
    """`localcut <args>` as its own process, the way a shell runs it.

    In-process calls cannot see this: main() configures logging with
    basicConfig, which does nothing once a root handler exists, and pytest
    installs one before any test runs."""
    return subprocess.run(
        [sys.executable, "-m", "localcut_engine.cli", *args, "--engine", engine_url]
        + ["--token", TOKEN],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=180,
    )


def test_a_client_command_prints_no_request_log(engine):
    """httpx logs every request it sends at INFO, and main() set the root
    logger to INFO for every command, so `projects` printed

        ... httpx HTTP Request: GET http://127.0.0.1:.../projects "HTTP/1.1 200 OK"

    to stderr above its own listing."""
    listed = localcut(engine, "projects")

    assert listed.returncode == 0, listed.stderr
    assert listed.stdout == "no projects\n"
    assert "HTTP Request" not in listed.stderr


def test_render_progress_is_not_interleaved_with_request_logs(engine, capsys):
    """`render` polls /jobs every two seconds, and each poll added a request
    line to the progress it prints, so a long render's log was mostly
    those."""
    run(engine, "create", "a quiet render", "--json")
    project_id = json_out(capsys)["id"]

    rendered = localcut(engine, "render", project_id, "--timeout", "120")

    assert rendered.returncode == 0, rendered.stderr
    assert "render finished" in rendered.stdout
    assert "HTTP Request" not in rendered.stderr


# -- the exit statuses a script branches on ----------------------------------


def test_an_unreachable_engine_exits_2_and_says_how_to_start_one(capsys):
    """Distinct from 'the render failed': only one of the two is worth
    retrying, and a script cannot tell them apart from a message."""
    dead = f"http://127.0.0.1:{free_port()}"

    assert cli.main(["projects", "--engine", dead, "--token", "x"]) == automation.EXIT_UNREACHABLE

    error = capsys.readouterr().err
    assert "no engine at" in error
    assert "localcut serve" in error


def test_a_dropped_connection_says_what_a_refused_one_does(monkeypatch, capsys):
    """The same fact, reported by a host that drops instead of refusing.

    Whether nothing-is-listening comes back as a refusal or as a timeout is a
    property of the host, not of the engine: a firewalled remote box drops the
    packet, and so does macOS for a port that is bound but not listening. The
    person reading the message has the same thing to do either way.

    Forced rather than provoked with a real socket, because the whole point is
    that which one a platform produces is not under this test's control - the
    macOS CI leg is where the gap showed up, and a test that can only fail
    there is a test this repo would run three times a week.

    `httpx.ConnectTimeout` is not a subclass of `httpx.ConnectError`; it
    descends from `TimeoutException`. That is exactly how it reached the
    generic branch and printed `[Errno 60] Operation timed out` - the errno
    this message exists to replace.
    """

    def drop(*args, **kwargs):
        raise httpx.ConnectTimeout("timed out")

    monkeypatch.setattr(httpx.Client, "request", drop)
    dead = f"http://127.0.0.1:{free_port()}"

    assert cli.main(["projects", "--engine", dead, "--token", "x"]) == automation.EXIT_UNREACHABLE

    error = capsys.readouterr().err
    assert "no engine at" in error
    assert "localcut serve" in error
    # The one thing a refusal does not have to say. A dropped packet is the
    # shape a firewall makes, and on a remote engine that is the likelier
    # cause than a server nobody started.
    assert "firewall" in error


def test_a_bad_token_says_which_flag_fixes_it(engine, capsys):
    assert run(engine, "projects", token="wrong-token") == automation.EXIT_FAILED

    error = capsys.readouterr().err
    assert "rejected the token" in error
    assert "LOCALCUT_TOKEN" in error


def test_a_missing_project_reports_the_engine_s_own_reason(engine, capsys):
    assert run(engine, "render", "0123456789") == automation.EXIT_FAILED

    assert "not found" in capsys.readouterr().err


def test_exporting_a_project_that_never_rendered_says_to_render_it(engine, capsys, tmp_path):
    """The failure a first-time script hits: `export` before `render`. The
    404 underneath it is about an artifact hash, which explains nothing."""
    run(engine, "create", "unrendered", "--json")
    project_id = json_out(capsys)["id"]

    assert run(engine, "export", project_id, "--out", str(tmp_path / "x.mp4")) == 1

    assert "run `render` first" in capsys.readouterr().err


# -- templates over the wire -------------------------------------------------


def test_a_template_round_trips_through_two_files_and_a_new_project(engine, capsys, tmp_path):
    run(engine, "create", "the original", "--aspect", "16:9", "--json")
    source_id = json_out(capsys)["id"]

    document = tmp_path / "template.json"
    assert run(engine, "template", "export", source_id, "--out", str(document), "--json") == 0
    # `--out` wrote the document; stdout carries the result, like every other
    # command's --json — so the file is where the template is read from.
    assert json_out(capsys)["path"] == str(document)
    assert json.loads(document.read_text(encoding="utf-8"))["nodes"]

    assert run(engine, "template", "import", str(document), "--title", "the copy", "--json") == 0
    result = json_out(capsys)

    assert result["project"]["title"] == "the copy"
    assert result["project"]["id"] != source_id
    assert result["project"]["aspect"] == "16:9"


def test_importing_a_junk_template_file_fails_before_any_request(capsys, tmp_path):
    """No engine flag needed — the file is read first, so a typo in a path
    does not look like a connection problem."""
    broken = tmp_path / "broken.json"
    broken.write_text("{not json", encoding="utf-8")

    assert cli.main(["template", "import", str(broken), "--engine", "http://127.0.0.1:1"]) == 1

    assert "not valid JSON" in capsys.readouterr().err


def test_importing_a_template_reports_what_it_would_spend(engine, capsys, tmp_path):
    """A template pinned to a cloud model spends the importer's money on the
    author's choice of provider. The note has to arrive with the project id,
    not with the bill."""
    run(engine, "create", "cloudy", "--json")
    source_id = json_out(capsys)["id"]
    document = tmp_path / "cloudy.json"
    run(engine, "template", "export", source_id, "--out", str(document), "--json")
    capsys.readouterr()

    payload = json.loads(document.read_text(encoding="utf-8"))
    payload["nodes"]["script"]["model"] = "cloud:claude-sonnet-5"
    document.write_text(json.dumps(payload), encoding="utf-8")

    assert run(engine, "template", "import", str(document)) == 0

    assert "cloud:claude-sonnet-5" in capsys.readouterr().out


# -- workflows and packs over the wire ---------------------------------------

_WORKFLOW = {
    "1": {"class_type": "CheckpointLoaderSimple", "inputs": {}},
    "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "%%PROMPT%%"}},
    "3": {"class_type": "SaveImage", "inputs": {}},
}


def _workflow_file(tmp_path, document) -> str:
    path = tmp_path / "workflow.json"
    path.write_text(json.dumps(document), encoding="utf-8")
    return str(path)


def test_a_builtin_workflow_imports_and_then_lists(engine, capsys, tmp_path):
    path = _workflow_file(tmp_path, _WORKFLOW)

    assert run(engine, "workflow", "import", path, "--name", "my-clip", "--json") == 0
    capsys.readouterr()
    assert run(engine, "workflow", "list", "--json") == 0

    rows = json_out(capsys)
    assert [row["name"] for row in rows] == ["my-clip"]
    assert rows[0]["placeholders"] == ["%%PROMPT%%"]


def test_check_reviews_without_importing(engine, capsys, tmp_path):
    """A dry run has to leave nothing behind, or `--check` is a worse version
    of the real thing."""
    path = _workflow_file(tmp_path, _WORKFLOW)

    assert run(engine, "workflow", "import", path, "--name", "dry", "--check", "--json") == 0
    capsys.readouterr()
    run(engine, "workflow", "list", "--json")

    assert json_out(capsys) == []


def test_a_workflow_needing_a_disabled_pack_is_refused_by_name(engine, capsys, tmp_path):
    path = _workflow_file(
        tmp_path, {**_WORKFLOW, "9": {"class_type": "VHS_VideoCombine", "inputs": {}}}
    )

    assert run(engine, "workflow", "import", path, "--name", "needs-pack") == 1

    error = capsys.readouterr().err
    assert "ComfyUI-VideoHelperSuite" in error
    assert "not enabled" in error


def test_enabling_a_pack_needs_the_risk_flag(engine, capsys):
    """The opt-in doc 07 risk 9 asks for, at the shell. A script cannot
    acknowledge third-party code execution by omission."""
    assert run(engine, "packs", "enable", "video-helper-suite", "--version", "1.2.3") == 1
    assert "third-party Python" in capsys.readouterr().err

    assert (
        run(
            engine,
            "packs",
            "enable",
            "video-helper-suite",
            "--version",
            "1.2.3",
            "--i-understand-the-risk",
            "--json",
        )
        == 0
    )
    assert json_out(capsys)["version"] == "1.2.3"


def test_the_same_workflow_imports_once_its_pack_is_enabled(engine, capsys, tmp_path):
    """The end-to-end version of the gate: identical bytes, different answer,
    because the operator made a decision in between."""
    path = _workflow_file(
        tmp_path, {**_WORKFLOW, "9": {"class_type": "VHS_VideoCombine", "inputs": {}}}
    )
    assert run(engine, "workflow", "import", path, "--name", "vhs") == 1
    capsys.readouterr()

    run(
        engine,
        "packs",
        "enable",
        "video-helper-suite",
        "--version",
        "1.2.3",
        "--i-understand-the-risk",
    )
    capsys.readouterr()

    assert run(engine, "workflow", "import", path, "--name", "vhs", "--json") == 0
    assert json_out(capsys)["packs_required"] == ["video-helper-suite"]


def test_listing_packs_always_carries_the_warning(engine, capsys):
    """The sentence has to travel with the thing it is about, or a client can
    present the enable action without it."""
    assert run(engine, "packs", "list", "--json") == 0

    catalog = json_out(capsys)
    assert "third-party Python" in catalog["warning"]
    assert all(pack["enabled"] is False for pack in catalog["packs"])


def test_removing_a_workflow_that_was_never_there_is_an_error(engine, capsys, tmp_path):
    assert run(engine, "workflow", "remove", "never-imported") == 1

    assert "unknown workflow" in capsys.readouterr().err


# -- output discipline -------------------------------------------------------


def test_json_output_is_only_json(engine, capsys):
    """A script parses stdout. Prose mixed into it means every consumer needs
    a filter, and the first one to forget gets a crash in production."""
    run(engine, "create", "parse me", "--json")

    parsed = json.loads(capsys.readouterr().out)  # would raise on any stray line
    assert parsed["id"]


def test_errors_go_to_stderr_leaving_stdout_clean(engine, capsys):
    assert run(engine, "render", "0123456789", "--json") == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err


def test_exporting_into_a_directory_that_does_not_exist_says_so(engine, capsys, tmp_path):
    """The write is as much a failure mode as the request. `--out
    build/cut.mp4` before `build/` exists is the ordinary way a CI script hits
    this, and a traceback about a WinError is not the automation contract this
    command advertises."""
    run(engine, "create", "unwritable", "--json")
    project_id = json_out(capsys)["id"]
    run(engine, "render", project_id, "--timeout", "120", "--json")
    capsys.readouterr()

    assert run(engine, "export", project_id, "--out", str(tmp_path / "no-dir" / "cut.mp4")) == 1

    error = capsys.readouterr().err
    assert error.startswith("error: could not write")
    assert "no-dir" in error


def test_importing_over_a_shipped_workflow_name_warns_before_it_lands(engine, capsys, tmp_path):
    """`--check` has to be able to say it BEFORE the replacement happens: the
    name decides which renders it takes over, and nothing afterwards shows
    that a packaged workflow was swapped."""
    path = _workflow_file(tmp_path, _WORKFLOW)

    assert run(engine, "workflow", "import", path, "--name", "clip_default", "--check") == 0

    assert "every project on this engine" in capsys.readouterr().out


# -- what "render" has to mean to a script -----------------------------------


def test_render_enqueues_work_when_the_queue_was_drained(engine, capsys, monkeypatch):
    """`render` on a project whose jobs were cancelled has to render it.

    The draft path used to POST an empty patch, and `patch` re-plans only when
    an op dirtied something — so nothing was enqueued, `wait_for_render` found
    nothing pending, and the command printed "render finished" and exited 0
    over a queue it had never filled. A script's next step would then export
    whatever the previous complete run left behind.

    The stage jobs wait at a gate until the test has cancelled them. The mock
    backend outruns the HTTP round trips that cancel it: on a fast runner the
    whole project finished before the first cancel landed, which left
    `render` nothing to do and failed this test with `pending` 0.
    """
    gate = threading.Event()
    execute = MockBackend.execute

    async def held(self, spec, ctx):
        # The script runs, so the screenplay expands into a graph to drain.
        if spec.kind is not NodeKind.SCRIPT:
            while not gate.is_set():
                await asyncio.sleep(0.01)
        return await execute(self, spec, ctx)

    monkeypatch.setattr(MockBackend, "execute", held)
    run(engine, "create", "drained", "--json")
    project_id = json_out(capsys)["id"]
    with gate_opened(gate), automation.EngineClient(engine, TOKEN) as client:
        # Wait for the screenplay to expand, then cancel everything still to do.
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            jobs = client.get("/jobs", params={"project_id": project_id}) or []
            if len(jobs) > 3:
                break
            time.sleep(0.05)
        # Cancel until nothing is left, rather than once over a single
        # snapshot. The re-plan enqueues the expanded graph one job at a time,
        # so the poll above can return between two puts, and the specs planned
        # after it - export is the last of them - reach the queue only once
        # the cancels have already run. Sleeping a fixed 0.3s and hoping was
        # what left a queued export job behind on a loaded runner.
        drained_by = time.monotonic() + 30
        while time.monotonic() < drained_by:
            active = automation.active_jobs(client, project_id)
            if not active:
                break
            for job in active:
                try:
                    client.post(f"/jobs/{job['id']}/cancel")
                except automation.EngineError:
                    pass  # it finished on its own between the list and the cancel
            time.sleep(0.05)
        assert not automation.active_jobs(client, project_id), "the queue should be drained"

        assert run(engine, "render", project_id, "--no-wait", "--json") == 0

        assert json_out(capsys)["pending"] > 0


class _TriggerStub:
    """An engine that enqueues, then drains before /jobs is asked.

    The interesting parameter is what /jobs answers AFTER the trigger: a mock
    backend renders in microseconds, so "the queue is already empty" is a
    state a real engine reaches on its own between two HTTP calls.
    """

    def __init__(self, enqueued: int, *, still_active: int = 0) -> None:
        self.enqueued = enqueued
        self.still_active = still_active
        self.posted: list[str] = []
        # Overridable, because what a proxy puts in a 200 is not a dict.
        self.body: object = {"enqueued": enqueued}

    def post(self, path: str, **kwargs: object) -> object:
        self.posted.append(path)
        return self.body

    def get(self, path: str, **kwargs: object) -> list[dict]:
        assert path == "/jobs"
        # /jobs takes an OPTIONAL project_id, so dropping the filter is not an
        # error the engine reports - it just answers for every project on the
        # box. Asserted here because that difference is invisible otherwise.
        assert kwargs.get("params") == {"project_id": "p1"}, (
            f"/jobs was asked without this project's filter: {kwargs!r}"
        )
        return [{"id": f"j{i}", "status": "queued"} for i in range(self.still_active)]


def _no_wait(client, *, final: bool = False) -> None:
    cli._render_command(
        argparse.Namespace(project_id="p1", no_wait=True, json=True, final=final, timeout_s=60),
        client,
    )


def test_no_wait_counts_the_jobs_it_queued_not_the_ones_that_survive_the_poll(capsys):
    """The count `--no-wait` prints is the answer a script branches on.

    It used to come from a /jobs poll taken after the trigger returned, which
    the scheduler runs during. With a fast backend the whole queue can drain
    in that gap, so the command reported "0 job(s) queued" over a render that
    had just enqueued thirty - and did so precisely when the engine was
    quickest. A script reading 0 as "nothing to wait for" then exports the
    previous run's cut.
    """
    client = _TriggerStub(enqueued=30, still_active=0)

    _no_wait(client)

    assert json_out(capsys)["pending"] == 30


def test_no_wait_still_counts_work_this_render_did_not_enqueue(capsys):
    """Enqueueing nothing does not mean nothing is outstanding: a second
    `render --no-wait` over a queue still draining from the first one has a
    real count to report, and the trigger's own number is 0."""
    client = _TriggerStub(enqueued=0, still_active=4)

    _no_wait(client)

    assert json_out(capsys)["pending"] == 4


@pytest.mark.parametrize(
    ("enqueued", "still_active", "expected"),
    [
        pytest.param(30, 5, 30, id="the-trigger-knows-more"),
        pytest.param(12, 40, 40, id="the-queue-knows-more"),
    ],
)
def test_no_wait_reports_whichever_count_is_larger(capsys, enqueued, still_active, expected):
    """Both halves non-zero, in both directions, because that is the only
    shape that says which composition this is. A sum would answer 35 and 52,
    double-counting the jobs the poll can still see; taking the first truthy
    one would answer 30 and 12, under-reporting a queue that outlives this
    render. Neither is a number a script should size its wait on.
    """
    _no_wait(_TriggerStub(enqueued=enqueued, still_active=still_active))

    assert json_out(capsys)["pending"] == expected


@pytest.mark.parametrize(
    "body",
    [
        pytest.param(b"<html>maintenance</html>", id="html-page"),
        pytest.param([{"id": "j1"}], id="a-list"),
        pytest.param("ok", id="a-string"),
        pytest.param(None, id="empty-body"),
        pytest.param({"enqueued": "lots"}, id="not-a-number"),
        pytest.param({"ok": True}, id="no-such-field"),
    ],
)
def test_no_wait_survives_a_trigger_body_it_cannot_read(capsys, body):
    """A count is worth less than the operator's ability to read the screen.

    `EngineClient.request` returns raw bytes for a 200 whose body is not JSON
    - a proxy in front of a remote engine answering with its own page is the
    way that arrives - and every non-mapping shape reaches this the same way.
    The render has already been triggered by the time the body is read, so
    refusing to count is right and crashing over it is not: this file's
    contract is a sentence and an exit status, never a traceback.
    """
    client = _TriggerStub(enqueued=0, still_active=2)
    client.body = body

    _no_wait(client)

    assert json_out(capsys)["pending"] == 2


def test_a_waiting_render_never_reads_the_trigger_body(capsys):
    """The waiting path reaches its own report over a body it cannot read.

    Driven with `no_wait=False` on purpose: the waiting branch emits no
    `pending` key at all, so a test that asserts one here is reporting on
    the branch it meant to exclude. What this pins is the reading of the
    trigger body, not where that read sits - `enqueued_count` answers for
    every shape, so moving the call across the branch is unobservable and
    no test can hold it in place.
    """
    client = _TriggerStub(enqueued=0)
    client.body = b"<html>maintenance</html>"

    assert (
        cli._render_command(
            argparse.Namespace(
                project_id="p1", no_wait=False, json=True, final=False, timeout_s=60
            ),
            client,
        )
        == automation.EXIT_OK
    )

    # The waiting path reports failures, not a count - and got that far
    # without reading a body it has no use for.
    assert json_out(capsys)["failed"] == []


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        pytest.param({"enqueued": 30}, 30, id="a-count"),
        pytest.param({"enqueued": 0}, 0, id="nothing-enqueued"),
        pytest.param({"enqueued": -3}, 0, id="never-negative"),
        pytest.param({"enqueued": True}, 0, id="a-bool-is-not-a-count"),
        pytest.param({"enqueued": 2.9}, 0, id="a-float-is-not-a-count"),
        pytest.param({"enqueued": "30"}, 0, id="a-string-is-not-a-count"),
        pytest.param({}, 0, id="no-such-field"),
        pytest.param(None, 0, id="empty-body"),
        pytest.param(b"<html>maintenance</html>", 0, id="not-json"),
        pytest.param([{"enqueued": 30}], 0, id="a-list"),
    ],
)
def test_the_count_a_trigger_reports_it_enqueued(body, expected):
    """The CLI and the MCP server both read this field through here, so what
    it answers for a strange body is a shared contract rather than one
    command's local caution. A bool is an int in Python and a count that
    arrived as text is a count nobody checked, so neither is accepted."""
    assert automation.enqueued_count(body) == expected


def test_no_wait_reports_a_finalize_the_same_way(capsys):
    """--final routes to /finalize, which returns the same `enqueued` count.
    Reading it on only one of the two branches is how they drift."""
    client = _TriggerStub(enqueued=12, still_active=0)

    _no_wait(client, final=True)

    assert client.posted == ["/projects/p1/finalize"]
    assert json_out(capsys)["pending"] == 12


class _JobsStub:
    """Just enough EngineClient for wait_for_render: a canned /jobs history."""

    def __init__(self, *polls: list[dict]) -> None:
        self._polls = list(polls)

    def get(self, path: str, **kwargs: object) -> list[dict]:
        assert path == "/jobs"
        return self._polls.pop(0) if len(self._polls) > 1 else self._polls[0]


OLD = {"id": "old", "status": "failed", "spec": {"node_id": "s3.clip"}}
MINE = {"id": "mine", "status": "queued", "spec": {"node_id": "s1.clip"}}
BROKE = {**MINE, "status": "failed", "error": "out of memory"}


def test_a_failure_from_an_earlier_render_is_not_reported_as_this_one():
    """/jobs is the project's whole history — nothing deletes rows and the
    query has no status or time bound. Reporting every FAILED row as this
    render's failure meant one clip that failed once made `render` exit 1
    forever, so a CI job could never go green again."""
    failed = automation.wait_for_render(
        _JobsStub([OLD, MINE], [OLD, {**MINE, "status": "done"}]),
        "p1",
        timeout_s=30,
        not_mine=frozenset({"old"}),
    )

    assert failed == []


def test_a_failure_from_this_render_is_still_reported():
    """The bound above must not swallow the failures the command exists to
    report."""
    failed = automation.wait_for_render(
        _JobsStub([OLD, MINE], [OLD, BROKE]), "p1", timeout_s=30, not_mine=frozenset({"old"})
    )

    assert [job["id"] for job in failed] == ["mine"]


def test_a_job_that_fails_before_the_first_poll_is_still_this_render_s():
    """Why the snapshot is the CALLER's and not the wait's.

    Taken at the first poll, it would classify anything already terminal as
    somebody else's — including a job of this render that failed in the
    moment between the trigger and that poll. The command would then print
    "render finished" and exit 0 over a render that failed, which is the
    worse of the two directions to be wrong in.
    """
    failed = automation.wait_for_render(
        _JobsStub([BROKE]), "p1", timeout_s=30, not_mine=frozenset({"old"})
    )

    assert [job["id"] for job in failed] == ["mine"]


class _RenderStub(_JobsStub):
    """A waiting `render` from start to finish: the /jobs snapshot taken
    before the trigger, the trigger itself, then the polls."""

    def post(self, path: str, **kwargs: object) -> object:
        return {"enqueued": 1}


def _wait_for(client, *, as_json: bool) -> int:
    return cli._render_command(
        argparse.Namespace(project_id="p1", no_wait=False, json=as_json, final=False, timeout_s=60),
        client,
    )


STOPPED = {**MINE, "status": "cancelled"}
STOPPED_EXPORT = {"id": "exp", "status": "cancelled", "spec": {"node_id": "export"}}


def test_a_render_that_was_cancelled_exits_1_and_names_what_was_cancelled(capsys):
    """Exit 0 is "succeeded", the one status a script reads as "carry on",
    and a render whose clip was stopped did not finish its work: nothing
    downstream of the clip rendered either, so the next step would export
    whatever the previous complete run left behind."""
    client = _RenderStub([OLD], [OLD, STOPPED, STOPPED_EXPORT])

    assert _wait_for(client, as_json=False) == automation.EXIT_FAILED

    out = capsys.readouterr().out
    assert "s1.clip: cancelled" in out
    assert "export: cancelled" in out
    assert "render finished" not in out


def test_the_json_report_lists_the_cancelled_jobs_apart_from_the_failed_ones(capsys):
    client = _RenderStub([OLD], [OLD, STOPPED, STOPPED_EXPORT])

    assert _wait_for(client, as_json=True) == automation.EXIT_FAILED

    report = json_out(capsys)
    assert report["failed"] == []
    assert report["cancelled"] == [{"node_id": "s1.clip"}, {"node_id": "export"}]


def test_a_cancel_from_an_earlier_render_is_not_this_one_s():
    """The same bound failures get: an export someone stopped last week is
    in /jobs for good, and must not fail every render since."""
    earlier = {**STOPPED_EXPORT, "id": "earlier"}
    client = _RenderStub([earlier], [earlier, {**MINE, "status": "done"}])

    assert _wait_for(client, as_json=True) == automation.EXIT_OK


def test_a_job_the_engine_replaced_is_not_a_cancelled_render():
    """A re-plan cancels a queued job whose inputs moved and queues the one
    that replaces it, so the node still renders. Only the newest job for a
    node says whether its work was left undone."""
    replaced = {**STOPPED, "created_at": 1.0}
    replacement = {"id": "new", "status": "done", "spec": {"node_id": "s1.clip"}, "created_at": 2.0}

    unfinished = automation.wait_for_render(
        _JobsStub([replacement, replaced]), "p1", timeout_s=30, not_mine=frozenset()
    )

    assert unfinished == []


# -- what the client refuses to call success ---------------------------------


def test_pinning_a_certificate_against_a_cleartext_url_is_refused():
    """httpx ignores `verify` entirely for an http:// base url, so `--cert`
    there is not a weaker check, it is no check — the token and every provider
    key go out in the clear with the operator believing they are pinned."""
    with pytest.raises(automation.EngineError, match="not https"):
        automation.EngineClient("http://gpu-box:7830", TOKEN, cert=Path("engine.pem"))


def test_a_redirect_is_not_treated_as_a_successful_request():
    """httpx does not follow redirects by default, so a proxy that upgrades
    http->https or canonicalises the host returned a bodyless 302 that fell
    through every check to `return None` — which `render` read as "enqueued"
    and `export` wrote to disk as a finished cut, both exiting 0."""
    redirector = _RedirectServer()
    with redirector as url, automation.EngineClient(url, TOKEN) as client:
        with pytest.raises(automation.EngineError, match="redirected"):
            client.post("/projects/p1/render")


def test_a_redirect_does_not_land_on_disk_as_an_export(tmp_path):
    """The same hole in `download`, where it is worse: the empty body would be
    renamed over the destination, so the atomic rename that exists to stop a
    truncated file wearing a finished export's name delivered exactly that."""
    out = tmp_path / "cut.mp4"
    redirector = _RedirectServer()
    with redirector as url, automation.EngineClient(url, TOKEN) as client:
        with pytest.raises(automation.EngineError, match="redirected"):
            client.download("/projects/p1/export/otio", out)

    assert not out.exists()


class _RedirectServer:
    """A server that 302s everything, the way a reverse proxy in front of the
    engine does."""

    def __enter__(self) -> str:
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        class Handler(BaseHTTPRequestHandler):
            def _redirect(self) -> None:
                self.send_response(302)
                self.send_header("Location", "https://elsewhere.example/")
                self.send_header("Content-Length", "0")
                self.end_headers()

            do_GET = do_POST = _redirect

            def log_message(self, *args: object) -> None:
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", free_port()), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return f"http://127.0.0.1:{self._server.server_port}"

    def __exit__(self, *exc: object) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=10)
