"""Version-aware ingestion facade; converters are immutable replay dependencies.

``xlsx_csv`` is PERMANENTLY the ``openxml-v2`` converter (ingestion_v2): the archived
validation_v2 imports this name and must replay byte-identically (finding C-01).
scripts/check-archive-imports.py and test_ingestion_facade.py enforce the binding.
New code uses ``xlsx_canonical`` / ``CURRENT_XLSX_CONVERSION`` (openxml-v3) instead;
``check_conversion`` dispatches on the stored conversion_version, failing closed on unknown ones.
"""

from .ingestion_v2 import *  # noqa: F403
from .ingestion_v2 import CONVERSION_TELEMETRY, xlsx_csv  # noqa: F401  (pinned to openxml-v2)
from .ingestion_v3 import CONVERSION_XLSX as CURRENT_XLSX_CONVERSION  # noqa: F401
from .ingestion_v3 import (  # noqa: F401
    EXCEL_DATE_CODE,
    add_excel_date_warnings,
    check_conversion,
    converter_warnings,
    xlsx_canonical,
)
