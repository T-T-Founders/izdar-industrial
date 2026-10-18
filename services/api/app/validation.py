"""v3 engine facade: the Web reference engine and the ephemeral demo endpoint.

Stored imports do not validate through this facade: new imports use the v5 engine with a
frozen screening snapshot (screening.py, remediation.RULESET), and historical replay binds
the engine version recorded with each import (remediation.baseline).
"""

from .validation_v3 import *  # noqa: F403
from .validation_v3 import _decode, _table, _profiles, reference_time  # noqa: F401
