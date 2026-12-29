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


class TestProjectEndpoints(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base_tmp = Path(self.tmp.name).resolve()
        self.proj_root = base_tmp / "proj_root"
        self.empty_root = base_tmp / "empty_root"
        self.proj_root.mkdir(parents=True)
        self.empty_root.mkdir(parents=True)

        (self.proj_root / "README.md").write_text("# Demo Project\n\nIntro paragraph.\n", encoding="utf-8")
        (self.proj_root / "docs" / "ml" / "results").mkdir(parents=True)
        (self.proj_root / "docs" / "ml" / "results" / "2026-12-03_test.md").write_text("# ML Test Result\nDetails.\n", encoding="utf-8")

        ml_ds = self.proj_root / "labelstudio" / "ml_dataset"
        ml_ds.mkdir(parents=True)
        (ml_ds / "split.json").write_text(json.dumps({
            "seed": 42,
            "per_group": {"train": 10, "val": 2, "test": 2},
        }), encoding="utf-8")
        (ml_ds / "all_labelled.json").write_text(json.dumps([
            {
                "pair_id": "p1",
                "set": "annotations_2002_corrected",
                "left_meta": "contract: C1\nfunction: f1",
                "right_meta": "contract: C2\nfunction: f2",
                "left_source": "function f1() {}",
                "right_source": "function f2() {}",
                "clone_type": "T3",
                "relationship": "Functionally Equivalent",
            },
            {
                "pair_id": "p2",
                "set": "annotations_1000_batch_1.2.0",
                "left_meta": "contract: C3\nfunction: f3",
                "right_meta": "contract: C4\nfunction: f4",
                "left_source": "function f3() {}",
                "right_source": "function f4() {}",
                "clone_type": "T3",
                "relationship": "Functionally Related",
            },
        ]), encoding="utf-8")

        prop_dir = self.proj_root / "reports" / "integrated_v4" / "proposals" / "batch_t3_003"
        prop_dir.mkdir(parents=True)
        (prop_dir / "selection_summary.json").write_text(json.dumps({"selected": 2000, "token_identical": 38}), encoding="utf-8")
        roles_dir = self.proj_root / "reports" / "integrated_v4" / "t3_roles"
        roles_dir.mkdir(parents=True)
        (roles_dir / "summary.json").write_text(json.dumps({"pairs": 85870, "roles": {"eq_local": 2474}}), encoding="utf-8")

        self.proj_mod = serve.Module(id="demo_proj", name="Demo Proj", type="project", root=self.proj_root)
        self.empty_mod = serve.Module(id="empty_proj", name="Empty Proj", type="project", root=self.empty_root)
        self._prev_modules = dict(serve.MODULES)
        serve.MODULES = {"demo_proj": self.proj_mod, "empty_proj": self.empty_mod}

    def tearDown(self):
        serve.MODULES = self._prev_modules
        serve._ctx.module = None
        self.tmp.cleanup()

    def test_project_overview_pairing_and_runs_populated(self):
        serve._ctx.module = self.proj_mod
        ov = serve.api_overview({})
        self.assertEqual(ov["stats"]["total_labelled"], 2)
        self.assertEqual(ov["stats"]["t3_equivalent_total"], 1)
        self.assertEqual(len(ov["stats"]["batch_breakdown"]), 2)
        self.assertEqual(len(ov["ml_results"]), 1)

        pr = serve.api_pairing({})
        self.assertEqual(len(pr["batches"]), 1)
        self.assertEqual(pr["batches"][0]["kind"], "proposal")
        self.assertEqual(pr["batches"][0]["pipeline"], "integrated_v4")
        self.assertEqual(len(pr["t3_roles"]), 1)
        self.assertEqual(pr["t3_roles"][0]["data"]["pairs"], 85870)

        rn = serve.api_runs({})
        self.assertEqual(rn["ml_total"], 2)
        self.assertEqual(rn["ml_split"]["per_group"]["train"], 10)
        self.assertTrue(any(d["path"].endswith("2026-12-03_test.md") for d in rn["ml_docs"]))

    def test_project_endpoints_empty_repo_graceful(self):
        serve._ctx.module = self.empty_mod
        ov = serve.api_overview({})
        self.assertEqual(ov["stats"]["llm_runs"], 0)
        pr = serve.api_pairing({})
        self.assertEqual(pr["batches"], [])
        self.assertEqual(pr["t3_roles"], [])
        rn = serve.api_runs({})
        self.assertEqual(rn["runs"], [])
        self.assertEqual(rn["ml_docs"], [])


if __name__ == "__main__":
    unittest.main()
