"""Build a Docker archive for the isolated HTTP test site. Only role hashes enter the image."""
import argparse
import gzip
import json
import re
import tarfile
import tempfile
from pathlib import Path

from pack_nas_image import (
    ROOT, BASE, VERSION, FILES, application_layer, digest, encode, pack,
    require, stream_digest, verify,
)


REPO = "hj1262-http-test"
TEST_FILES = tuple(f for f in FILES if f != "init-nas.mjs") + ("direct-test.mjs",)
PORTS = {"18443/tcp": {}}
VOLUMES = {"/app/data": {}}
COMMAND = ["node", "direct-test.mjs"]


def read_hashes(run):
    require(re.fullmatch("[a-z0-9-]{1,48}", run), "Invalid run name")
    path = ROOT / "tmp" / f"http-{run}-config.json"
    require(path.is_file() and path.resolve() == path and path.stat().st_nlink == 1, "Invalid file")
    bundle = json.loads(path.read_bytes())
    require(isinstance(bundle, dict) and list(bundle) == ["codeHashes"], "Invalid fields")
    hashes = bundle["codeHashes"]
    require(isinstance(hashes, list) and len(hashes) == 7 and
            all(isinstance(h, str) and re.fullmatch("[0-9a-f]{64}", h) for h in hashes)
            and len(set(hashes)) == 7, "Expected seven distinct role digests")
    return encode({"codeHashes": hashes})


def configure(cfg):
    env = [v for v in cfg["Env"] if v.partition("=")[0] in {"NODE_VERSION", "YARN_VERSION", "PATH"}]
    cfg.update(User="node", WorkingDir="/app", Cmd=COMMAND, Env=env + ["TZ=Asia/Shanghai"],
               ExposedPorts=PORTS, Volumes=VOLUMES)


def check_image(raw, config):
    with tarfile.open(raw) as archive:
        manifest, = json.load(archive.extractfile("manifest.json"))
        require(manifest["RepoTags"] == [f"{REPO}:{VERSION}"], "Wrong image")
        cfg = json.load(archive.extractfile(manifest["Config"]))["config"]
        require(cfg["User"] == "node" and cfg["Cmd"] == COMMAND and cfg["Volumes"] == VOLUMES
                and cfg["ExposedPorts"] == PORTS, "Invalid Docker config")
        with tarfile.open(fileobj=archive.extractfile(manifest["Layers"][-1])) as layer:
            allowed = {"app", "app/lib", "app/public", "app/data", "app/private", "app/http-config.json"}
            allowed.update("app/" + f for f in TEST_FILES)
            require(set(layer.getnames()) == allowed and len(layer.getnames()) == len(allowed),
                    "Unexpected files in application layer")
            require(layer.extractfile("app/http-config.json").read() == config, "Unexpected configuration")
            for name in TEST_FILES:
                require(layer.extractfile("app/" + name).read() == (ROOT / name).read_bytes(),
                        f"Source changed during build: {name}")


def build(run):
    config = read_hashes(run)
    require(digest((BASE / "config.json").read_bytes()) ==
            "sha256:98f9bb5782a822b7a796239bc6f7d3d649566e92eaa07bdd0ba0abbd7539b634", "Unknown base image")
    dest = ROOT / "dist" / f"{REPO}-{VERSION}-{run}-amd64.tar.gz"
    dest.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        raw, zipped = Path(tmp) / "image.tar", Path(tmp) / "image.tar.gz"
        with raw.open("wb") as out:
            expected = pack(out, repository=REPO, configure=configure,
                            layer_builder=lambda epoch: application_layer(epoch, TEST_FILES, http_config=config))
        verify(raw, expected)
        check_image(raw, config)
        with raw.open("rb") as source, gzip.open(zipped, "wb", compresslevel=5) as target:
            checksum = stream_digest(source, target)
        with gzip.open(zipped, "rb") as source:
            require(stream_digest(source) == checksum, "Compressed image mismatch")
        with zipped.open("rb") as stream:
            print(dest, stream_digest(stream))
        zipped.replace(dest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run")
    build(parser.parse_args().run)
