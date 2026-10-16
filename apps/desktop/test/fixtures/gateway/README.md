# Synthetic gateway-v1 interoperability fixtures

Canonical bytes produced by the repository's frozen Python `gateway_v1` and
`Spool.export`, not by the Desktop converter under test. No plant endpoints or
measurements. Simulator: PLANT_A/S1/CO2/kg, seed 7, epoch
2026-10-01T00:00:00Z, 1000 ms, base 10, amplitude 0, three ticks.
Page one limits to two ticks, page two starts after sequence 1; overlap starts
after 0. Missing uses offline_every=2. Counter changes the declared quantity.

Registers encode uint16 fff0 (scale .001), int16 fff6 (offset .5), swapped uint32
03040102, int32 fffffffe, float32 3dcccccd (binary 0.1) and the smallest positive
binary32 00000001. Endpoint 127.0.0.1:1502 is metadata only. No network was used
to make these fixtures. Values are exact Python Fraction/Decimal results.

CI also builds the actual standalone gateway archive, produces fresh JSON/CSV,
imports both into separate current Desktop databases and compares canonical CSV
bytes across Python and JS, then corrects/reopens/exports the JSON import.
