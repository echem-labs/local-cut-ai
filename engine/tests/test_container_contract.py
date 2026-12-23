"""The container image's supply-chain pins and the compose file that runs it,
read off the files.

No job builds this image or starts the compose file — test_cli_name.py says
so where it explains why it reads the Dockerfile itself — so nothing else in
the suite can tell whether the pins hold or what the compose file hands the
engine. What can be checked here is cheap and is the only check there is.
"""

import calendar
import re
from pathlib import Path

import yaml

DOCKERFILE = Path(__file__).resolve().parents[2] / "engine" / "Dockerfile"
COMPOSE = Path(__file__).resolve().parents[2] / "deploy" / "docker-compose.yml"

# The release an FFmpeg-Builds download URL names, e.g.
# autobuild-2026-09-30-13-08.
_AUTOBUILD_RELEASE = re.compile(
    r"https://github\.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/"
    r"autobuild-(?P<year>\d{4})-(?P<month>\d{2})-(?P<day>\d{2})-\d{2}-\d{2}/"
)


def _instructions(text: str) -> list[str]:
    """One string per instruction, continuations joined and comments dropped."""
    body = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
    return [line.strip() for line in re.sub(r"\\\n\s*", " ", body).splitlines() if line.strip()]


def test_the_ffmpeg_pin_is_a_digest():
    """A blank or truncated pin verifies nothing while still looking like a
    pin, and the build that would have caught it is not one CI runs."""
    assert re.search(r"^ARG FFMPEG_SHA256=[0-9a-f]{64}$", DOCKERFILE.read_text(), re.MULTILINE)


def test_the_ffmpeg_pin_is_a_month_end_build():
    """FFmpeg-Builds deletes nearly every build it publishes.
    `util/prunetags.sh` in FFmpeg-Builds/FFmpeg-Builds runs after each daily
    build, keeps the 14 newest autobuild releases and the newest one of each
    of the last 24 months, and deletes the rest along with their assets. A
    pin to any other build 404s about two weeks after it was published, and
    the image stops building with nothing changed in this repository.

    The last build of a month that has ended is the one kept for two years,
    so that is what the pin has to be. A tag dated the last day of its month
    is that build unless FFmpeg-Builds ran twice that day. Then only the
    later run is kept, and the date alone cannot tell the two apart.
    """
    url = next(
        step.removeprefix("ARG FFMPEG_URL=")
        for step in _instructions(DOCKERFILE.read_text())
        if step.startswith("ARG FFMPEG_URL=")
    )
    release = _AUTOBUILD_RELEASE.match(url)
    assert release, f"FFMPEG_URL is not an FFmpeg-Builds autobuild release: {url}"

    year, month, day = (int(release[part]) for part in ("year", "month", "day"))
    assert day == calendar.monthrange(year, month)[1], (
        f"FFMPEG_URL pins the build of {year}-{month:02d}-{day:02d}, which FFmpeg-Builds "
        "deletes once 14 newer builds exist. Pin the last build of a month that has ended."
    )


def test_the_ffmpeg_tarball_is_verified_by_something_every_builder_runs():
    """`ADD --checksum=` is a BuildKit feature: the legacy builder accepts the
    flag, ignores it, and builds clean against a digest that does not match.
    podman, buildah and any runner with BuildKit disabled take that path, and
    this container is network-exposed and processes untrusted media — so the
    verification that has to hold is one in a RUN, which every builder
    executes.

    Asserted against the step that unpacks the tarball rather than against
    the file. A check anywhere would satisfy a whole-file search while the
    unpacking step went on reading whatever was downloaded; what matters is
    that nothing uses the file before something has verified it.
    """
    unpacking = next(
        step
        for step in _instructions(DOCKERFILE.read_text())
        if "tar -xf /tmp/ffmpeg.tar.xz" in step
    )

    assert "sha256sum -c" in unpacking
    assert unpacking.index("sha256sum -c") < unpacking.index("tar -xf")
    # The pin, not a second copy of the digest for the two to drift apart on.
    assert "${FFMPEG_SHA256}" in unpacking


def test_the_image_and_localcuts_own_setup_pin_the_same_linux_ffmpeg():
    """The container installs FFmpeg from this Dockerfile, and a Linux engine
    outside one can set up its own copy from the programs manifest. The pin
    is written down in both, so a bump to one alone would leave the GPU box
    and the desktop rendering with different builds, and the image's
    month-end check above would no longer cover the copy LocalCut sets up.
    """
    from localcut_engine.programs.manifest import load_programs_manifest

    steps = _instructions(DOCKERFILE.read_text())
    url = next(s.removeprefix("ARG FFMPEG_URL=") for s in steps if s.startswith("ARG FFMPEG_URL="))
    digest = next(
        s.removeprefix("ARG FFMPEG_SHA256=") for s in steps if s.startswith("ARG FFMPEG_SHA256=")
    )
    pinned = load_programs_manifest().asset("ffmpeg", "linux-x64")
    assert pinned is not None, "the programs manifest pins no FFmpeg for linux-x64"
    assert (pinned.url, pinned.sha256) == (url, digest)


def _engine_service() -> dict:
    return yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))["services"]["engine"]


def test_the_compose_file_leaves_the_script_model_to_auto():
    """LOCALCUT_LLM_MODEL is an operator's pin: set, it names the script
    model on every machine. A default in the compose file is a pin nobody
    chose, and it asked an 8 GB card for qwen3:14b, a model the first-run
    screen had told the user not to pull. Passed through bare it is set only
    when the operator's shell sets it."""
    environment = _engine_service().get("environment") or {}
    assert isinstance(environment, dict), "the engine's environment is no longer a mapping"
    assert environment.get("LOCALCUT_LLM_MODEL") is None, (
        f"the compose file pins the script model: {environment['LOCALCUT_LLM_MODEL']!r}"
    )


def test_the_engine_container_can_see_the_gpu_it_recommends_for():
    """Auto picks the script model, and the first-run screen its models, from
    the hardware probe, which reads the card through nvidia-smi. A container
    with no GPU reserved has no nvidia-smi and no card, so the probe reports
    none and every box is treated as one with no GPU."""
    devices = (
        ((_engine_service().get("deploy") or {}).get("resources") or {}).get("reservations") or {}
    ).get("devices") or []
    assert any(
        device.get("driver") == "nvidia" and "gpu" in (device.get("capabilities") or [])
        for device in devices
    ), "the engine service reserves no NVIDIA GPU"
