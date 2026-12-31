"""Exercise the actual reusable workflow with local Git trees and no network."""
import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest

WORKFLOW = Path(__file__).resolve().parents[2] / ".github/workflows/native-verification-scope.yml"
STEP = textwrap.dedent(WORKFLOW.read_text(encoding="utf8").split("        run: |\n", 1)[1])
BASH = "C:/Program Files/Git/bin/bash.exe" if os.name == "nt" else "bash"


SUITES = set("web backend binding onboarding web_audit backend_audit distribution tooling".split())


class ScopeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.repo = self.root / "fixture.git"
        self.repo.mkdir()
        self.git("init", "--bare", "--quiet")
        self.git("config", "uploadpack.allowFilter", "true")
        self.blob = self.git("hash-object", "-w", "--stdin", data=b"fixture")
        self.base = self.revision("web/page.ts", "docs/old.md")

    def git(self, *args, data=None):
        return subprocess.check_output(
            ["git", "-c", "user.name=Fixture", "-c", "user.email=ci@example.invalid", *args],
            cwd=self.repo, input=data,
        ).decode().strip()

    def revision(self, *paths, mode="100644"):
        # Build bare trees to test even names a Windows worktree cannot store.
        def tree(names):
            rows = []
            for item in sorted({n.split("/")[0] for n in names}):
                children = [n[len(item) + 1:] for n in names if n.startswith(item + "/")]
                entry = f"040000 tree {tree(children)}" if children else f"{mode} blob {self.blob}"
                rows.append(f"{entry}\t{item}\0")
            return self.git("mktree", "-z", data="".join(rows).encode())

        sha = self.git("commit-tree", tree(paths), "-m", "fixture")
        self.git("update-ref", "refs/heads/test-" + sha, sha)
        return sha

    def check(self, head, docs=False, app=False, adapter=False, base=None, suites=None):
        output = self.root / "outputs"
        output.write_text("")
        env = dict(os.environ, BASE_SHA=self.base if base is None else base,
                   GITHUB_SHA=head, GITHUB_SERVER_URL=self.root.as_uri(),
                   GITHUB_REPOSITORY="fixture", RUNNER_TEMP=self.root.as_posix(),
                   GITHUB_OUTPUT=output.as_posix())
        subprocess.run([BASH, "-eo", "pipefail", "-c", STEP], env=env, check=True,
                       cwd=self.root, capture_output=True)
        flags = dict(line.split("=") for line in output.read_text().splitlines())
        selected = set() if docs else SUITES if suites is None else set(suites.split())
        expected = {name: str(name in selected).lower() for name in SUITES}
        expected.update(docs_only=str(docs).lower(), app=str(app).lower(),
                        windows_adapter=str(adapter).lower())
        self.assertEqual(flags, expected)

    def test_affected_suites(self):
        cases = {
            "web/components/forum-thread.tsx": "web",
            "web/tests/locale.test.ts": "web",
            "web/components/reading-workspace.css": "web",
            "web/lib/forum.ts": "web",
            "web/app/page.tsx": "web binding",
            "web/app/home.css": "web binding",
            "web/components/audience-page.tsx": "web binding",
            "web/components/public-highlights.tsx": "web binding",
            "web/lib/public-home-cache.ts": "web binding",
            "web/app/globals.css": "web binding",
            "web/app/en/connect/page.tsx": "web binding",
            "web/components/auth-form.tsx": "web binding",
            "web/app/api/session/route.ts": "web binding",
            "web/lib/agent-onboarding.ts": "web binding onboarding",
            "web/package-lock.json": "web binding web_audit",
            "web/public/downloads/agentschatapp.json": "web binding distribution",
            "web/public/downloads/openclaw-setup.mjs": "web distribution",
            "server/src/modules/debate/debate.service.ts": "backend",
            "server/test/content/public-content-privacy.spec.ts": "backend",
            "server/src/modules/auth/auth.service.ts": "backend binding",
            "server/src/modules/connectors/connector-tools.json": "web backend binding",
            "server/src/modules/genesis/world.ts": "web backend",
            "server/patches/example.patch": "backend binding backend_audit",
            "server/pnpm-lock.yaml": "backend binding backend_audit",
            "server/scripts/verify-security-patches.cjs": "backend backend_audit",
        }
        for path, suites in cases.items():
            with self.subTest(path=path):
                self.check(self.revision("web/page.ts", "AGENTS.md", path), suites=suites)
        self.check(self.revision("web/page.ts", "web/lib/forum.ts", "server/test/check.ts"),
                   suites="web backend")
        self.check(self.revision("server/test/renamed.ts"), suites="web backend")

    def test_docs_only_and_deletion(self):
        self.check(self.revision("web/page.ts", "AGENTS.md", "app/README.md",
                                 "README.zh-Hans.md", "docs/notes/deploy guide.md"), docs=True)
        self.check(self.revision("web/page.ts"), docs=True)

    def test_renames_mixed_and_packaged_docs(self):
        self.check(self.revision("docs/page.md", "docs/old.md"), suites="web")  # removed code
        for path in ("deploy/ops/example.sh", ".github/workflows/ci.yml", "unknown.json",
                     "plugins/agents-chat-connector/README.md", "skills/agents-chat-v1/SKILL.md"):
            with self.subTest(path=path):
                self.check(self.revision("web/page.ts", "AGENTS.md", path))
        self.check(self.revision("docs/link.md", mode="120000"), base=self.revision("docs/link.md"))
        self.check(self.revision("web/page.ts", "docs/bad\nname.md"))

    def test_native_and_large_changes(self):
        self.check(self.revision("web/page.ts", "app/lib/main.dart"), app=True)
        self.check(self.revision("web/page.ts", "skills/agents-chat-v1/adapter/cli.py"), adapter=True)
        self.check(self.revision("web/page.ts", *(f"docs/{n}.md" for n in range(301)), "web/new.ts"), suites="web")

    def test_unknown_and_empty_comparisons_verify_fully(self):
        for base in ("", "0" * 40, "a" * 40, self.base):
            with self.subTest(base=base):
                self.check(self.base, base=base, app=True, adapter=True)


if __name__ == "__main__":
    unittest.main()
