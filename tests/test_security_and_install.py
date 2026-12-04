"""Integration & safety invariant tests for security-check.sh and install.sh."""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SECURITY_SCRIPT = REPO_ROOT / "scripts" / "security-check.sh"
INSTALL_SCRIPT = REPO_ROOT / "install.sh"


class TestSecurityCheckScript(unittest.TestCase):
    def test_passes_clean_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "hello.txt").write_text("clean content\n", encoding="utf-8")
            proc = subprocess.run([str(SECURITY_SCRIPT), tmp], capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn("[PASS]", proc.stdout)

    def test_blocks_synthetic_secret_in_directory_and_staged_diff(self):
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(["git", "-C", tmp, "init", "-q"], check=True)
            # Construct synthetic token dynamically so static scanners do not flag this test
            fake_tok = "ghp_" + ("A1b2C3d4E5" * 3)
            leak = Path(tmp) / "config.txt"
            leak.write_text(f"token={fake_tok}\n", encoding="utf-8")

            proc_dir = subprocess.run([str(SECURITY_SCRIPT), tmp], capture_output=True, text=True)
            self.assertNotEqual(proc_dir.returncode, 0)
            self.assertIn("[BLOCKED]", proc_dir.stderr)

            subprocess.run(["git", "-C", tmp, "add", "config.txt"], check=True)
            proc_staged = subprocess.run(
                [str(SECURITY_SCRIPT), "--staged", tmp], capture_output=True, text=True
            )
            self.assertNotEqual(proc_staged.returncode, 0)
            self.assertIn("[BLOCKED]", proc_staged.stderr)

    def test_blocks_staged_env_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(["git", "-C", tmp, "init", "-q"], check=True)
            (Path(tmp) / ".env").write_text("PORT=3000\n", encoding="utf-8")
            subprocess.run(["git", "-C", tmp, "add", "-f", ".env"], check=True)
            proc = subprocess.run(
                [str(SECURITY_SCRIPT), "--staged", tmp], capture_output=True, text=True
            )
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn(".env", proc.stderr)


class TestInstallScriptSafetyInvariant(unittest.TestCase):
    def test_install_preserves_existing_real_directory_then_checks_and_uninstalls(self):
        with tempfile.TemporaryDirectory() as fake_home:
            env = dict(os.environ)
            env["PR_DELIVERY_HOME"] = fake_home

            # Pre-create a real non-symlink user directory to verify zero data loss
            existing_dir = Path(fake_home) / ".gemini" / "config" / "skills" / "pr-delivery"
            existing_dir.mkdir(parents=True)
            sentinel = existing_dir / "custom-user-note.txt"
            sentinel.write_text("do not delete me", encoding="utf-8")

            p_install = subprocess.run([str(INSTALL_SCRIPT)], env=env, capture_output=True, text=True)
            self.assertEqual(p_install.returncode, 0, p_install.stderr)
            self.assertIn("[BACKUP]", p_install.stdout)

            # Verify backup preserved user's sentinel file
            backups = list(existing_dir.parent.glob("pr-delivery.bak.*"))
            self.assertEqual(len(backups), 1)
            self.assertEqual((backups[0] / "custom-user-note.txt").read_text(), "do not delete me")

            # Verify --check passes
            p_check = subprocess.run([str(INSTALL_SCRIPT), "--check"], env=env, capture_output=True, text=True)
            self.assertEqual(p_check.returncode, 0, p_check.stderr)

            # Verify --uninstall removes symlinks cleanly
            p_un = subprocess.run([str(INSTALL_SCRIPT), "--uninstall"], env=env, capture_output=True, text=True)
            self.assertEqual(p_un.returncode, 0, p_un.stderr)
            self.assertFalse(existing_dir.exists())


if __name__ == "__main__":
    unittest.main()
