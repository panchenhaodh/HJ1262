"""Offline Docker-save archive for DSM. Run from anywhere with Python 3.9+."""

import gzip
import hashlib
import io
import json
import re
import tarfile
import tempfile
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "tmp" / "node-image"
REPOSITORY, VERSION = "hj1262-remote", "0.5.5"
DEST = ROOT / "dist" / f"{REPOSITORY}-{VERSION}-amd64.tar"
FILES = (
    "server.mjs", "nas.mjs", "init-nas.mjs", "package.json",
    "lib/calculation.mjs", "lib/examples.mjs", "lib/experiment.mjs",
    "lib/nas-auth.mjs", "lib/sequence.mjs", "lib/lan-access.mjs", "lib/roster.mjs",
    "public/air.svg", "public/app.css", "public/app.js", "public/import.mjs",
    "public/index.html", "public/panel.css", "public/panel.html", "public/panel.js",
    "public/sequence.css", "public/sequence.js",
    "public/roster.css", "public/roster.js",
    "public/record-print.js", "public/record-desk.js", "public/result-layout.js", "public/archive-desk.js",
    "public/JL071.svg", "public/JL072.svg", "public/JL074.svg",
)
SECRET = re.compile(
    rb"""-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE)-----|["']?codes["']?\s*[:=]\s*\[""",
    re.IGNORECASE,
)
CHUNK = 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def stream_digest(source, copy_to=None):
    checksum = hashlib.sha256()
    while block := source.read(CHUNK):
        checksum.update(block)
        if copy_to is not None:
            copy_to.write(block)
    return "sha256:" + checksum.hexdigest()


def check_descriptor(descriptor, size, checksum, name):
    require(descriptor["size"] == size, f"{name}: size mismatch")
    require(descriptor["digest"] == checksum, f"{name}: registry SHA256 mismatch")


def load_base():
    manifest = json.loads((BASE / "manifest.json").read_bytes())
    require(manifest["schemaVersion"] == 2, "Expected a single-platform OCI or Docker v2 manifest")
    payload = (BASE / "config.json").read_bytes()
    check_descriptor(manifest["config"], len(payload), digest(payload), "config.json")
    image = json.loads(payload)
    require((image["os"], image["architecture"]) == ("linux", "amd64"), "Expected linux/amd64")
    config = image["config"]
    require(any(v.startswith("NODE_VERSION=24.") for v in config["Env"]), "Expected Node 24")
    require(config.get("Entrypoint") == ["docker-entrypoint.sh"], "Unexpected Node entrypoint")
    count = len(manifest["layers"])
    require(count and image["rootfs"]["type"] == "layers", "Invalid rootfs")
    require(len(image["rootfs"]["diff_ids"]) == count, "Wrong number of diff IDs")
    require(sum(not item.get("empty_layer") for item in image["history"]) == count,
            "History does not match base layers")
    return manifest["layers"], image


def write_bytes(archive, name, payload, epoch):
    info = tarfile.TarInfo(name)
    info.mtime = epoch
    info.size = len(payload)
    info.mode = 0o644
    archive.addfile(info, io.BytesIO(payload))


def application_layer(epoch, files=FILES, *, http_config=None):
    # Never traverse the working tree or add a directory recursively. The two writable
    # folders exist only as synthetic tar headers, even if populated on this host.
    layer = io.BytesIO()
    with tarfile.open(fileobj=layer, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for dirname in ("app", "app/lib", "app/public", "app/data", "app/private"):
            info = tarfile.TarInfo(dirname)
            info.type = tarfile.DIRTYPE
            info.mtime, info.mode = epoch, 0o755
            if dirname in {"app/data", "app/private"}:
                info.uid = info.gid = 1000
                info.mode = 0o700
            archive.addfile(info)
        for name in files:
            path = ROOT / name
            require(path.is_file() and not path.is_symlink() and path.resolve(strict=True) == path
                    and path.stat().st_nlink == 1, f"Expected a regular, unlinked file: {name}")
            data = path.read_bytes()
            data.decode("utf-8", errors="strict")
            require(data and b"\x00" not in data and not SECRET.search(data),
                    f"Unexpected binary or credential material in {name}")
            if name == "package.json":
                require(json.loads(data)["version"] == VERSION, "Release version does not match package.json")
            write_bytes(archive, "app/" + name, data, epoch)
        if http_config is not None:
            info = tarfile.TarInfo("app/http-config.json")
            info.uid = info.gid = 1000
            info.size, info.mtime, info.mode = len(http_config), epoch, 0o400
            archive.addfile(info, io.BytesIO(http_config))
    return layer.getvalue()


def base_layer(archive, name, index, descriptor, diff_id, epoch):
    # Keep the original layer tar byte-for-byte, including whiteouts and padding.
    # Stream one layer at a time. No base filesystem entries are ever extracted.
    path = BASE / f"{index}.blob"
    with path.open("rb") as blob, tempfile.TemporaryFile(dir=BASE) as plain:
        check_descriptor(descriptor, path.stat().st_size, stream_digest(blob), path.name)
        blob.seek(0)
        compressed = blob.read(2) == b"\x1f\x8b"
        blob.seek(0)
        if compressed:
            with gzip.GzipFile(fileobj=blob, mode="rb") as source:
                actual = stream_digest(source, plain)
        else:
            actual = stream_digest(blob, plain)
        require(actual == diff_id, f"{path.name}: uncompressed diff ID mismatch")
        info = tarfile.TarInfo(name)
        info.size, info.mtime, info.mode = plain.tell(), epoch, 0o644
        plain.seek(0)
        with tarfile.open(fileobj=plain, mode="r:"):
            pass
        plain.seek(0)
        archive.addfile(info, plain)


def pack(output, *, repository=REPOSITORY, configure=None, layer_builder=application_layer):
    descriptors, image = load_base()
    now = datetime.now(timezone.utc).replace(microsecond=0)
    epoch = int(now.timestamp())
    image["created"] = now.isoformat().replace("+00:00", "Z")
    config = image["config"]
    if configure is None:
        config["Env"] = [item for item in config["Env"] if item.partition("=")[0] not in {"LAB_DOCKER", "TZ"}]
        config["Env"].extend(["LAB_DOCKER=1", "TZ=Asia/Shanghai"])
        config.update(WorkingDir="/app", User="node", ExposedPorts={"18443/tcp": {}},
                      Cmd=["node", "nas.mjs", "--https"])
    else:
        configure(config)
    layer = layer_builder(epoch)
    diff_ids = image["rootfs"]["diff_ids"]
    diff_ids.append(digest(layer))
    image["history"].append({
        "created": image["created"],
        "created_by": f"COPY {repository}:{VERSION} /app" + (" and prepare private volumes" if configure is None else ""),
    })
    history = [item for item in image["history"] if not item.get("empty_layer")]
    payload = encode(image)
    config_name = digest(payload)[7:] + ".json"
    expected = {}
    with tarfile.open(fileobj=output, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        def put(name, data):
            write_bytes(archive, name, data, epoch)
            expected[name] = digest(data)

        paths = []
        parent = None
        for i, diff_id in enumerate(diff_ids):
            # Use a chain ID for each directory so repeated layer contents cannot collide.
            chain = diff_id if parent is None else digest(f"sha256:{parent} {diff_id}".encode())
            layer_id = chain[7:]
            path = layer_id + "/layer.tar"
            paths.append(path)
            legacy = {"id": layer_id, "created": history[i]["created"], "os": "linux", "architecture": "amd64"}
            if parent is not None:
                legacy["parent"] = parent
            if i == len(descriptors):
                legacy["config"] = config
                put(path, layer)
            else:
                base_layer(archive, path, i, descriptors[i], diff_id, epoch)
                expected[path] = diff_id
            put(layer_id + "/VERSION", b"1.0")
            put(layer_id + "/json", encode(legacy))
            parent = layer_id
        put(config_name, payload)
        put("repositories", encode({repository: {VERSION: parent}}))
        put("manifest.json", encode([{
            "Config": config_name, "RepoTags": [f"{repository}:{VERSION}"], "Layers": paths,
        }]))
    return expected


def verify(path, expected):
    remaining = expected.copy()
    with tarfile.open(path, "r:") as archive:
        for entry in archive:
            require(entry.isfile() and entry.name in remaining, "Unexpected or duplicate archive entry")
            with archive.extractfile(entry) as source:
                require(stream_digest(source) == remaining.pop(entry.name), f"{entry.name}: verification failed")
    require(not remaining, "Incomplete image archive")


def main():
    DEST.parent.mkdir(parents=True, exist_ok=True)
    temp = tempfile.NamedTemporaryFile(dir=DEST.parent, suffix=".tar.part", delete=False)
    path = Path(temp.name)
    try:
        with temp:
            expected = pack(temp)
        verify(path, expected)
        with path.open("rb") as stream:
            checksum = stream_digest(stream)
        path.replace(DEST)
        print(f"{DEST}  {DEST.stat().st_size} bytes  {checksum}")
    finally:
        path.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
