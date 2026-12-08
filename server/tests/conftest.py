import os
import sys
import tempfile
from pathlib import Path

os.environ.setdefault("VILLAGE_DB", str(Path(tempfile.mkdtemp()) / "import.db"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
