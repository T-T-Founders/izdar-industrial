"""Run real tests and expose failures through normal GitHub check annotations."""

import os
import unittest
from pathlib import Path

if __name__ == "__main__":
    suite = unittest.defaultTestLoader.discover(str(Path(__file__).parent))
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if os.environ.get("GITHUB_ACTIONS") == "true":
        for test, message in result.errors + result.failures:
            message = message.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
            print(f"::error title={test.id()}::{message}", flush=True)
    if result.testsRun == 0:
        print("::error title=gateway tests::no tests were discovered", flush=True)
        raise SystemExit(1)  # an empty or renamed suite must never read as green
    raise SystemExit(0 if result.wasSuccessful() else 1)
