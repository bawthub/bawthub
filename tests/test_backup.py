"""deploy/backup.sh (TASK-4793): the nightly backup, its second copy and restore.

A stub Docker keeps "databases" as files and volumes as folders, and runs the
script's own tar and sh commands on them, so what goes in and what comes back
are compared for real. The live proof on real PostgreSQL is in the task.
"""

import json
import os
import re
import stat
import subprocess
import tarfile
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy"
KEY = "A" * 43 + "="
OTHER_KEY = "B" * 43 + "="
VOLUMES = [
    "frontend-storage",
    "app-media",
    "avatar-assets",
    "skill-sources",
    "bridge-dev",
    "bridge-claude",
    "workspace-files",
    "workspace-state",
]

DOCKER = r"""#!/usr/bin/env python3
import os, re, subprocess, sys
from pathlib import Path
root = Path(os.environ["STUB"]); dbs = root / "dbs"; args = sys.argv[1:]
with open(root / "docker.log", "a") as log: log.write(" ".join(args) + "\n")
def out(b): sys.stdout.buffer.write(b); sys.stdout.flush()
if args[0] == "ps":
    if "label=com.docker.compose.service=postgres" in args: print("pg1")
    elif "label=com.docker.compose.service=frontend" in args: print("web1")
    else: print("pg1\nweb1\nbots1")
elif args[0] == "inspect":
    print(os.environ.get("STUB_VERSION", "0.2.0") if "version" in args[2] else "sha256:pgimage")
elif args[:2] == ["volume", "inspect"]:
    sys.exit(0 if (root / "volumes" / args[2]).is_dir() else 1)
elif args[0] in ("start", "stop"): pass
elif args[0] == "exec":
    prog, rest = args[3], args[4:]
    if prog == os.environ.get("STUB_FAIL"): sys.exit(1)
    if prog == "pg_dump": out(b"PGDMP" + (dbs / rest[-1]).read_bytes())
    elif prog == "pg_restore":
        data = sys.stdin.buffer.read()
        if not data.startswith(b"PGDMP"): sys.exit(1)
        if "-d" in rest: (dbs / rest[rest.index("-d") + 1]).write_bytes(data[5:])
    elif prog == "createdb": (dbs / rest[-1]).touch(exist_ok=False)
    elif prog == "dropdb":
        if "--if-exists" not in rest and not (dbs / rest[-1]).exists(): sys.exit(1)
        (dbs / rest[-1]).unlink(missing_ok="--if-exists" in rest)
    elif prog == "psql":
        sql = rest[-1]
        for a, b in re.findall(r'ALTER DATABASE "(\S+)" RENAME TO "(\S+)"', sql): (dbs / a).rename(dbs / b)
        if "RENAME" in sql and os.environ.get("STUB_FAIL") == "after swap": sys.exit(1)
        if "FROM pg_database" in sql: print(int((dbs / re.search(r"= '(\S+)'", sql)[1]).exists()))
        elif "pg_database_size" in sql: print(os.environ.get("STUB_DB_KIB", "1"))
        elif "information_schema" in sql: print(3)
elif args[0] == "run":
    if "/usr/local/bin/bh-crypt" in args:
        assert args[args.index("--log-driver") + 1] == "none"
        os.execlp("node", "node", os.environ["TEST_CRYPT"], args[-1])
    name, _, mode = args[args.index("-v") + 1].partition(":")
    assert args[args.index("--log-driver") + 1] == "none"
    here = str(root / "volumes" / name)
    assert Path(here).is_dir(), "docker would create " + name
    i = args.index("--entrypoint")
    prog, rest = args[i + 1], [a.replace("/data", here) for a in args[i + 3:]]
    if os.environ.get("STUB_FAIL") == f"{name} {mode.split(':')[-1]}": sys.exit(125)
    sys.exit(subprocess.run([prog, *rest]).returncode)
else: sys.exit("stub docker: " + " ".join(args))
"""

SYSTEMCTL = r"""#!/usr/bin/env bash
echo "$*" >> "$STUB/systemctl.log"
[[ "$*" == *"start --no-block"* ]] || exit 0
unit="$HOME/.config/systemd/user/${*: -1}"
env=(); while IFS= read -r l; do l="${l#Environment=\"}"; env+=("${l%\"}"); done < <(grep ^Environment= "$unit")
cmd="$(sed -n 's/^ExecStart=://p' "$unit")"
env -i STUB="$STUB" STUB_FAIL="${STUB_FAIL:-}" "${env[@]}" bash -c "$cmd" >/dev/null 2>&1 &
"""

SSH = r"""#!/usr/bin/env bash
# Runs the remote command here, with the other computer's home as ~.
while [[ "$1" == -o ]]; do shift 2; done
echo "$1" >> "$STUB/ssh.log"
[[ ! -f "$STUB/unreachable" ]] || { echo "ssh: no route" >&2; exit 255; }
export HOME="$STUB/remote"; cd "$HOME" && exec sh -c "$2"
"""

BOOTSTRAP = """#!/usr/bin/env bash
[[ "$1" == paths ]] || exit 1
here="$(cd "$(dirname "$0")" && pwd)"
printf 'TENANT_NAME=sample\\nSECRETS_DIR=%s\\nSECRET_KEY_FILE=%s\\n' "$here" "$here/.llm-bawt-secret-key"
printf 'EXTERNAL_DB=%s\\nDB_USER=llm_bawt\\nDB_APP=llm_bawt\\nDB_FRONTEND=bawthub_frontend\\n' "${STUB_EXTERNAL:-0}"
"""


class BackupHarness(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="backup-test-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.home = self.root / "home"
        self.deploy = self.root / "install/deploy"
        self.stub = self.root / "stub"
        self.bin = self.root / "bin"
        self.folder = self.home / "bawthub-backups/sample"
        self.public = self.deploy / ".update-runner/public"
        for d in (
            self.home,
            self.public,
            self.bin,
            self.stub / "dbs",
            self.stub / "remote",
        ):
            d.mkdir(parents=True)
        (self.deploy / "backup.sh").write_text((DEPLOY / "backup.sh").read_text())
        (self.deploy / "bootstrap.sh").write_text(BOOTSTRAP)
        (self.deploy / "install.sh").write_text(
            'echo "installer $*" >> "$STUB/install.log"\n'
        )
        (self.deploy / "tenant.env").write_text("MODE=prod\n")
        self.key = self.deploy / ".llm-bawt-secret-key"
        self.key.write_text(KEY + "\n")
        for name, text in (
            ("docker", DOCKER),
            ("systemctl", SYSTEMCTL),
            ("ssh", SSH),
            ("loginctl", "#!/bin/sh\n"),
            ("uname", "#!/bin/sh\necho Linux\n"),
        ):
            (self.bin / name).write_text(text)
            (self.bin / name).chmod(0o755)
        self.fill("before")
        self.volume("app-config").mkdir()
        (self.volume("app-config") / "secret.key").write_text(KEY + "\n")

    def volume(self, name: str):
        return self.stub / f"volumes/sample_{name}"

    def fill(self, text: str):
        for db in ("llm_bawt", "bawthub_frontend"):
            (self.stub / "dbs" / db).write_text(f"{db} {text}")
        for name in VOLUMES:
            self.volume(name).mkdir(parents=True, exist_ok=True)
            (self.volume(name) / "file").write_text(f"{name} {text}")

    def contents(self):
        dbs = {p.name: p.read_text() for p in (self.stub / "dbs").iterdir()}
        files = {
            f"{n}/{p.name}": p.read_text()
            for n in VOLUMES
            for p in self.volume(n).iterdir()
        }
        return dbs, files

    def run_backup(self, *args: str, **env: str):
        return subprocess.run(
            ["bash", str(self.deploy / "backup.sh"), *args],
            capture_output=True,
            text=True,
            timeout=60,
            stdin=subprocess.DEVNULL,
            env={
                "PATH": f"{self.bin}:{os.environ['PATH']}",
                "HOME": str(self.home),
                "TEST_CRYPT": os.environ.get(
                    "TEST_CRYPT", str(DEPLOY.parent / "frontend/scripts/bh-crypt.mjs")
                ),
                "STUB": str(self.stub),
                **env,
            },
        )

    def ok(self, *args: str, **env: str):
        result = self.run_backup(*args, **env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def refused(self, message: str, *args: str, **env: str):
        result = self.run_backup(*args, **env)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(message, result.stdout + result.stderr)
        return result

    def status(self):
        return json.loads(self.ok("status", "--json").stdout)

    def backups(self, where: Path | None = None):
        return sorted(
            p
            for p in (where or self.folder).iterdir()
            if re.fullmatch(r"\d{8}T\d{6}Z", p.name)
        )


class Backup(BackupHarness):
    def test_locked_backup_on_another_install(self):
        recovery = self.root / "original.txt"
        self.ok("key", str(recovery))
        (self.deploy / "https-dns.env").write_text("TOKEN=private-dns-token\n")
        self.fill("private-chat-message")
        saved = self.contents()
        self.ok("run")
        [backup] = self.backups()
        secrets = recovery.read_bytes().splitlines()[3:] + [
            b"private-chat-message",
            b"private-dns-token",
            b"MODE=prod",
        ]
        for path in backup.iterdir():
            self.assertFalse(any(s in path.read_bytes() for s in secrets), path.name)
        config = self.volume("app-config")
        (config / "backup.key").unlink()
        self.key.write_text(OTHER_KEY + "\n")
        self.fill("later")
        later = self.contents()
        wrong = self.root / "wrong.txt"
        self.ok("key", str(wrong))
        args = ("restore", str(backup), "--yes", "--skip-safety-copy", "--key-file")
        self.refused("does not match", *args, str(wrong))
        self.assertEqual(self.contents(), later)
        self.assertFalse((self.stub / "install.log").exists())
        copy = self.home / "from manager.txt"
        copy.write_bytes(b"invalid")
        self.refused("invalid recovery file format", *args, str(copy))
        copy.write_bytes(b"\r\n".join(recovery.read_bytes().splitlines()))
        self.ok(*args, "~/from manager.txt")
        self.assertTrue((config / "backup-key-saved").exists())
        self.assertEqual(self.contents(), saved)
        self.assertTrue(self.key.read_bytes().strip() == secrets[0])
        self.assertTrue((config / "backup.key").read_bytes().strip() == secrets[1])
        self.ok("check", str(backup))

    def test_recovery_file(self):
        import hashlib
        import shutil

        # Simulate the missing interval support of Debian 12's default awk.
        awk = self.bin / "awk"
        awk.write_text(
            '#!/bin/sh\ncase "$*" in *"{43}"*) exit 1;; esac\n'
            f'exec "{shutil.which("awk")}" "$@"\n'
        )
        awk.chmod(0o755)

        target = self.deploy.parent / "recovery file.txt"
        result = self.run_backup("key", str(target))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(target.stat().st_mode & 0o777, 0o600)
        lines = target.read_bytes().splitlines(keepends=True)
        self.assertEqual(len(lines), 5)
        self.assertEqual(lines[0], b"BawtHub recovery v1\n")
        self.assertEqual(lines[1], b"Installation: sample\n")
        self.assertTrue(lines[3].strip() == self.key.read_bytes().strip())
        config = self.volume("app-config")
        self.assertTrue(
            lines[4].strip() == (config / "backup.key").read_bytes().strip()
        )
        self.assertTrue(lines[4] != lines[3])
        for line in lines[3:]:
            self.assertFalse(line.decode().strip() in result.stdout + result.stderr)
        marker = hashlib.sha256(b"".join(lines[3:])).hexdigest()
        self.assertEqual((config / "backup-key-saved").read_text(), marker + "\n")
        self.refused("new file", "key", str(target))
        self.assertFalse((self.deploy / ".backup/.current-recovery").exists())

    def test_on_schedules_makes_and_checks_the_first_backup_with_a_second_copy(self):
        nas = self.root / "my nas"
        out = self.ok("on", "--to", str(nas), "--at", "4:05").stdout
        self.assertIn("This backup can be read back.", out)
        timer = (
            self.home / ".config/systemd/user/bawthub-backup-sample.timer"
        ).read_text()
        self.assertIn("OnCalendar=*-*-* 04:05:00\nPersistent=true", timer)
        [backup] = self.backups()
        [copy] = self.backups(nas)
        names = {p.name for p in backup.iterdir()}
        self.assertEqual(names, {p.name for p in copy.iterdir()})
        self.assertEqual(
            names,
            {
                "app.dump",
                "frontend.dump",
                "llm-bawt-secret-key",
                "tenant.env",
                "backup.json",
                "SHA256SUMS",
                *(f"volume-{v}.tar.gz" for v in VOLUMES),
            },
        )
        for path in (self.folder, backup, *backup.iterdir()):
            self.assertEqual(stat.S_IMODE(path.stat().st_mode) & 0o077, 0, path)
        seen = json.loads((self.public / "backup.json").read_text())
        self.assertEqual(
            (seen["enabled"], seen["state"], seen["last_good_name"]),
            (True, "ok", backup.name),
        )
        self.assertTrue(seen["last_second_copy_at"])
        self.assertNotIn(
            KEY,
            json.dumps(seen) + out + (self.deploy / ".backup/backup.log").read_text(),
        )
        # Nothing left of the check, and the live databases untouched.
        self.assertEqual(
            {p.name for p in (self.stub / "dbs").iterdir()},
            {"llm_bawt", "bawthub_frontend"},
        )

    def test_what_was_attached_in_a_private_chat_is_left_out(self):
        for name in ("private-claude-0a1b", "9f8e"):
            sent = self.volume("workspace-files") / ".sent" / name
            sent.mkdir(parents=True)
            (sent / "a.txt").write_text("hi")
        self.ok("run")
        [backup] = self.backups()
        with tarfile.open(backup / "volume-workspace-files.tar.gz") as archive:
            names = archive.getnames()
        self.assertIn("./.sent/9f8e/a.txt", names)
        self.assertEqual([n for n in names if "private" in n], [])

    def test_second_copy_over_ssh_keeps_the_newest_and_only_removes_backups(self):
        self.ok("on", "--to", "alex@nas:backups", "--keep", "2")
        remote = self.stub / "remote/backups"
        # Someone else's files, and another installation sharing the place.
        others = ["holiday.jpg", "upload.part", "20200101T000000Z.part"]
        for name in others:
            (remote / name).write_text("mine")
        for where in (remote, self.folder):
            for name in ("20200102T000000Z", "20200103T000000Z.0123456789abcdef.part"):
                (where / name).mkdir()
                (where / name / "backup.json").write_text(
                    '{"install":"0123456789abcdef"}'
                )
        for _ in range(2):
            time.sleep(1.1)
            self.ok("run")
        self.assertEqual(len(self.backups()), 3)
        self.assertEqual(
            [p.name for p in self.backups(remote)], [p.name for p in self.backups()]
        )
        for name in others:
            self.assertTrue((remote / name).exists(), name)
        for where in (remote, self.folder):
            self.assertTrue((where / "20200103T000000Z.0123456789abcdef.part").exists())
        self.assertEqual(set((self.stub / "ssh.log").read_text().split()), {"alex@nas"})

    def test_an_unplugged_drive_fails_the_night_and_keeps_the_local_backup(self):
        nas = self.root / "nas"
        self.ok("on", "--to", str(nas))
        good = self.status()
        nas.rename(self.root / "unplugged")
        nas.mkdir()  # what an empty mount point looks like
        time.sleep(1.1)
        self.refused("not in the second place", "run")
        now = self.status()
        self.assertEqual(now["state"], "failed")
        self.assertIn("connected?", now["message"])
        self.assertNotEqual(now["last_good_name"], good["last_good_name"])
        self.assertEqual(now["last_second_copy_at"], good["last_second_copy_at"])
        self.assertEqual(list(nas.iterdir()), [])

    def test_a_failed_backup_leaves_no_half_backup_and_keeps_the_last_good_one(self):
        self.ok("run")
        good = self.status()
        for failing in ("pg_dump", "sample_app-media ro"):
            time.sleep(1.1)
            self.refused("could not save", "run", STUB_FAIL=failing)
            now = self.status()
            self.assertEqual(
                (now["state"], now["last_good_name"]),
                ("failed", good["last_good_name"]),
            )
            self.assertEqual(
                [p.name for p in self.folder.iterdir()], [good["last_good_name"]]
            )
        self.assertEqual(list((self.deploy / ".backup/.running").iterdir()), [])

    def test_one_at_a_time_and_a_dead_lock_does_not_block(self):
        locks = self.deploy / ".backup/.running"
        locks.mkdir(parents=True)
        # Marks left by a power loss: a dead number, and one reused since.
        (locks / "999999999").touch()
        (locks / str(os.getpid())).touch()
        self.ok("run")
        # Started together: the marks go down first, so two never both go on.
        time.sleep(1.1)
        env = {
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "HOME": str(self.home),
            "STUB": str(self.stub),
        }
        runs = [
            subprocess.Popen(
                ["bash", str(self.deploy / "backup.sh"), "run"],
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
            for _ in range(4)
        ]
        said = [run.communicate(timeout=60)[0] for run in runs]
        self.assertLessEqual(sum(run.returncode == 0 for run in runs), 1, said)
        for run, text in zip(runs, said, strict=True):
            if run.returncode:
                self.assertIn("already running", text)

    def test_on_says_when_the_first_backup_fails(self):
        self.refused(
            "the first one failed: could not save the llm_bawt database",
            "on",
            STUB_FAIL="pg_dump",
        )
        self.assertEqual(self.status()["enabled"], True)

    def test_a_docker_that_refuses_this_user_is_not_called_silent(self):
        docker = self.bin / "docker"
        for error, message in (
            ("permission denied while trying to connect", "restart this computer"),
            ("Cannot connect to the Docker daemon", "Docker isn't answering"),
        ):
            docker.write_text(f'#!/bin/sh\necho "{error}" >&2\nexit 1\n')
            self.refused(message, "run")

    def test_no_room_is_refused_before_writing(self):
        self.refused("isn't enough room", "run", STUB_DB_KIB=str(10**13))
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_off_and_renewing_the_schedule(self):
        self.ok("on", DOCKER_CONTEXT="desktop")
        units = self.home / ".config/systemd/user"
        before = (units / "bawthub-backup-sample.service").read_text()
        self.assertIn('"DOCKER_CONTEXT=desktop"', before)
        for unit in units.iterdir():
            unit.unlink()
        # The installer renews it with neither bh's Docker context nor its PATH.
        self.ok("_schedule", PATH=f"{self.bin}:/usr/bin:/bin")
        self.assertEqual((units / "bawthub-backup-sample.service").read_text(), before)
        self.ok("off")
        self.assertEqual(list(units.iterdir()), [])
        self.assertEqual(len(self.backups()), 1)
        self.assertFalse(
            json.loads((self.public / "backup.json").read_text())["enabled"]
        )
        self.ok("_schedule")
        self.assertEqual(list(units.iterdir()), [])

    def test_bad_places_and_external_databases_are_refused(self):
        for place in ("backups", "-oProxyCommand=x:y", "nas:a;reboot", r"D:\Backups"):
            self.refused("bh backup:", "on", "--to", place)
        self.refused("outside", "on", "--folder", str(self.deploy / "backups"))
        self.refused("your own database server", "on", STUB_EXTERNAL="1")
        self.assertFalse((self.deploy / ".backup/config").exists())


class Restore(BackupHarness):
    def setUp(self):
        super().setUp()
        self.ok("run")
        self.saved = self.contents()
        [self.backup] = self.backups()
        # Another computer: other data, its own key, and a file the backup lacks.
        self.fill("after")
        (self.volume("app-media") / "newer").write_text("newer")
        self.key.write_text(OTHER_KEY + "\n")
        (self.volume("app-config") / "secret.key").write_text(OTHER_KEY + "\n")

    def test_everything_comes_back_with_the_key(self):
        out = self.ok("restore", str(self.backup), "--yes").stdout
        self.assertEqual(self.contents(), self.saved)
        self.assertEqual(self.key.read_text().strip(), KEY)
        self.assertEqual(
            (self.volume("app-config") / "secret.key").read_text().strip(), KEY
        )
        self.assertEqual((self.stub / "install.log").read_text(), "installer install\n")
        # How it was before is a whole backup too.
        [before] = self.backups(self.folder / "before-restore")
        self.assertIn(str(before), out)
        self.assertFalse((before / "llm-bawt-secret-key").exists())
        self.assertTrue((before / "manifest.age").exists())
        undo = self.ok("restore", str(before), "--yes", "--skip-safety-copy")
        self.assertIn("Download it in Settings", undo.stdout)
        self.assertFalse((self.volume("app-config") / "backup-key-saved").exists())
        self.assertEqual((self.volume("app-media") / "newer").read_text(), "newer")

    def test_undo_preserves_previous_confirmation(self):
        marker = self.volume("app-config") / "backup-key-saved"
        self.ok("key", str(self.root / "saved.txt"))
        original = marker.read_bytes()
        self.ok("restore", str(self.backup), "--yes")
        self.assertFalse(marker.exists())
        [before] = self.backups(self.folder / "before-restore")
        self.ok("restore", str(before), "--yes", "--skip-safety-copy")
        self.assertEqual(marker.read_bytes(), original)

    def test_legacy_backup_cannot_claim_authentication(self):
        self.refused(
            "leave out --key-file",
            "restore",
            str(self.backup),
            "--yes",
            "--key-file",
            "unused",
        )

    def test_a_failure_before_the_switch_changes_nothing_and_starts_it_again(self):
        now = self.contents()
        for failing in ("pg_restore", "sample_bridge-claude rw"):
            self.refused(
                "Nothing was changed",
                "restore",
                str(self.backup),
                "--yes",
                "--skip-safety-copy",
                STUB_FAIL=failing,
            )
            self.assertEqual(self.contents(), now)
            self.assertEqual(self.key.read_text().strip(), OTHER_KEY)
            self.assertIn(
                "start pg1 web1 bots1", (self.stub / "docker.log").read_text()
            )
        self.assertFalse((self.stub / "install.log").exists())

    def test_a_restore_cut_off_after_the_switch_stays_stopped_until_finished(self):
        half = self.deploy / ".backup/restoring"
        # Someone's own database, whatever its name, is never cleaned up.
        for name in ("restore_app_20261229_1", "replaced_app_20261229_1"):
            (self.stub / "dbs" / name).write_text("mine")
            self.saved[0][name] = "mine"
        # The databases swapped, but the command that did it reported a failure;
        # then the key swapped too, but one volume could not be put back.
        for failing in ("after swap", "sample_app-config rw"):
            out = self.refused(
                "partly restored",
                "restore",
                str(self.backup),
                "--yes",
                STUB_FAIL=failing,
            ).stdout
            self.assertNotIn("Nothing was changed", out)
            self.assertTrue(half.exists())
        docker = (self.stub / "docker.log").read_text()
        self.assertNotIn("start pg1 web1", docker)
        self.assertFalse((self.stub / "install.log").exists())
        self.assertIn(
            f"bh backup restore {self.backup} --yes", self.ok("status").stdout
        )
        self.refused("a restore didn't finish", "run")
        # A new try that fails early must not start the half restored one.
        self.refused(
            "partly restored",
            "restore",
            str(self.backup),
            "--yes",
            STUB_FAIL="pg_restore",
        )
        self.ok("restore", str(self.backup), "--yes")
        self.assertEqual(self.contents(), self.saved)
        self.assertEqual(self.key.read_text().strip(), KEY)
        self.assertFalse(half.exists())
        [before] = self.backups(self.folder / "before-restore")
        self.assertFalse((before / "llm-bawt-secret-key").exists())
        self.assertTrue((before / "manifest.age").exists())

    def test_refusals_that_never_stop_bawthub(self):
        now = self.contents()
        self.refused("Add --yes", "restore", str(self.backup))
        self.refused(
            "Run bh update first",
            "restore",
            str(self.backup),
            "--yes",
            STUB_VERSION="0.1.9",
        )
        with open(self.backup / "app.dump", "ab") as dump:
            dump.write(b"x")
        self.refused("damaged", "restore", str(self.backup), "--yes")
        (self.backup / "volume-app-media.tar.gz").unlink()
        self.refused("bh backup:", "restore", str(self.backup), "--yes")
        self.assertEqual(self.contents(), now)
        self.assertNotIn("\nstop", (self.stub / "docker.log").read_text())


class Coverage(unittest.TestCase):
    # Volumes a backup leaves out, and why.
    LEFT_OUT = {
        "pg-data": "saved as database dumps",
        "app-config": "holds both keys and the download marker, never archive it",
        "app-storage": "nothing is kept there",
        "app-logs": "logs",
        "redis-data": "messages in transit",
        "service-token": "made again on start",
        "bridge-tokens": "made again on start",
        "api-key-app": "made again on start",
        "api-key-bridge": "made again on start",
        "api-key-web": "made again on start",
        "api-key-voice": "made again on start",
        "bridge-ssh": "opens this computer only",
        "workspace-link": "made again on start",
    }

    def test_every_volume_of_an_install_is_saved_or_left_out_on_purpose(self):
        script = (DEPLOY / "backup.sh").read_text()
        found = re.search(r'^VOLUMES="(.*)"$', script, re.M)
        assert found
        saved = found[1].split()
        self.assertEqual(saved, VOLUMES)
        declared = set()
        for name in ("base", "localdb"):
            text = (DEPLOY / f"compose/docker-compose.{name}.yml").read_text()
            declared |= set(
                re.findall(r"^  ([a-z-]+):", text.split("\nvolumes:\n")[1], re.M)
            )
        self.assertEqual(declared - set(saved) - set(self.LEFT_OUT), set())


if __name__ == "__main__":
    unittest.main()
