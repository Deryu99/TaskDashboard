"""Zero-dependency smoke tests for TaskDashboard serve.py."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zlib
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import serve  # noqa: E402


def _make_minimal_pdf(text: str) -> bytes:
    """Build a minimal valid single-page PDF with a FlateDecode content stream."""
    stream_raw = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin1")
    compressed = zlib.compress(stream_raw)
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n",
        (
            f"4 0 obj\n<< /Length {len(compressed)} /Filter /FlateDecode >>\nstream\n".encode("latin1")
            + compressed
            + b"\nendstream\nendobj\n"
        ),
    ]
    body = b"%PDF-1.4\n" + b"".join(objs) + b"%%EOF\n"
    return body


class TestServeCore(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base_tmp = Path(self.tmp.name).resolve()
        self.root = base_tmp / "course_root"
        self.mount_dir = base_tmp / "materials"
        self.root.mkdir(parents=True)
        self.mount_dir.mkdir(parents=True)
        (self.root / "exercises").mkdir()
        (self.root / "notes").mkdir()

        course_cfg = {
            "title": "Test Course",
            "exam_date": "2027-02-28",
            "topics": [
                {
                    "id": "1",
                    "title": "Bayes Decision Theory",
                    "exercises": "exercises/01_bayes.md",
                    "notes": ["notes/01_bayes.md"],
                }
            ],
        }
        (self.root / "course.json").write_text(json.dumps(course_cfg), encoding="utf-8")
        (self.root / "exercises" / "01_bayes.md").write_text(
            "## 1.1 Likelihood Ratio\nCompute the Bayes boundary.\n\n### Hint 1\nTake log.\n\n### Solution\nLinear boundary.\n",
            encoding="utf-8",
        )
        (self.root / "notes" / "01_bayes.md").write_text("# Bayes Notes\nContent.\n", encoding="utf-8")
        (self.mount_dir / "lecture01.pdf").write_bytes(_make_minimal_pdf("Bayes Optimal Classifier"))

        self.mod = serve.Module(
            id="testmod",
            name="Test Module",
            type="course",
            root=self.root,
            mounts={"materials": self.mount_dir},
        )
        self._prev_modules = dict(serve.MODULES)
        serve.MODULES = {"testmod": self.mod}
        serve._ctx.module = self.mod

    def tearDown(self):
        serve.MODULES = self._prev_modules
        serve._ctx.module = None
        self.tmp.cleanup()

    def test_safe_path_blocks_traversal_and_git(self):
        self.assertIsNotNone(serve.safe_path("course.json"))
        self.assertIsNotNone(serve.safe_path("materials/lecture01.pdf"))
        self.assertIsNone(serve.safe_path("../outside.txt"))
        self.assertIsNone(serve.safe_path("materials/../../secret.txt"))
        self.assertIsNone(serve.safe_path(".git/config"))

    def test_extract_pdf_pages_flate(self):
        pages = serve.extract_pdf_pages(self.mount_dir / "lecture01.pdf")
        self.assertEqual(len(pages), 1)
        self.assertEqual(pages[0]["page"], 1)
        self.assertIn("Bayes Optimal Classifier", pages[0]["text"])

    def test_progress_merge_including_mock_exams(self):
        status, res1 = serve.save_progress({
            "action": "save",
            "solved": ["1:1.1"],
            "mock_exams": [
                {
                    "id": "exam_1",
                    "title": "Mini Quiz",
                    "submitted_at": "2026-11-24T10:00:00Z",
                    "updated_at": "2026-11-24T10:00:00Z",
                    "total_score": 20,
                    "max_score": 30,
                }
            ],
        })
        self.assertEqual(status, 200)
        self.assertIn("1:1.1", res1["solved"])
        self.assertEqual(len(res1["mock_exams"]), 1)

        # Merge second exam + update first exam score
        status, res2 = serve.save_progress({
            "action": "mock_exam",
            "mock_exams": [
                {
                    "id": "exam_1",
                    "title": "Mini Quiz",
                    "submitted_at": "2026-11-24T10:00:00Z",
                    "updated_at": "2026-11-24T10:05:00Z",
                    "total_score": 25,
                    "max_score": 30,
                },
                {
                    "id": "exam_2",
                    "title": "Past-Exam Mode",
                    "submitted_at": "2026-11-25T12:00:00Z",
                    "updated_at": "2026-11-25T12:00:00Z",
                    "total_score": 50,
                    "max_score": 60,
                },
            ],
        })
        self.assertEqual(status, 200)
        self.assertEqual(len(res2["mock_exams"]), 2)
        self.assertEqual(res2["mock_exams"][0]["id"], "exam_2")
        self.assertEqual(res2["mock_exams"][1]["total_score"], 25)
        self.assertIn("1:1.1", serve.api_progress({})["solved"])

    def test_http_endpoints_smoke(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            base = f"http://127.0.0.1:{port}"
            with urllib.request.urlopen(f"{base}/api/modules") as r:
                mods = json.loads(r.read().decode("utf-8"))
                self.assertEqual(mods["modules"][0]["id"], "testmod")

            with urllib.request.urlopen(f"{base}/testmod/api/course") as r:
                course = json.loads(r.read().decode("utf-8"))
                self.assertEqual(course["title"], "Test Course")
                self.assertEqual(len(course["topics"]), 1)

            with urllib.request.urlopen(f"{base}/testmod/api/exercises?topic=1") as r:
                exs = json.loads(r.read().decode("utf-8"))
                self.assertEqual(len(exs["exercises"]), 1)
                self.assertEqual(exs["exercises"][0]["num"], "1.1")

            # POST without custom CSRF header should be rejected with 403
            req_no_hdr = urllib.request.Request(
                f"{base}/testmod/api/progress",
                data=json.dumps({"solved": ["1:1.1"]}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req_no_hdr)
            self.assertEqual(ctx.exception.code, 403)

            # POST with X-TaskDashboard header should succeed
            req_ok = urllib.request.Request(
                f"{base}/testmod/api/progress",
                data=json.dumps({"solved": ["1:1.1"]}).encode("utf-8"),
                headers={"Content-Type": "application/json", "X-TaskDashboard": "1"},
                method="POST",
            )
            with urllib.request.urlopen(req_ok) as r:
                body = json.loads(r.read().decode("utf-8"))
                self.assertTrue(body["ok"])
                self.assertIn("1:1.1", body["solved"])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
