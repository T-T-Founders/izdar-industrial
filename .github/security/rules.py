# Scanner fixtures: parsed as text by Semgrep, never executed.
import json
import pickle
import requests
import ssl
import yaml

# ruleid: python-dynamic-execution
eval(payload)
# ruleid: python-dynamic-execution
exec(payload)
# ok: python-dynamic-execution
json.loads(payload)
# ruleid: python-unsafe-deserialization
pickle.loads(payload)
# ruleid: python-unsafe-deserialization
yaml.load(payload, Loader=yaml.Loader)
# ok: python-unsafe-deserialization
yaml.safe_load(payload)
# ruleid: python-insecure-transport
requests.get(url, verify=False)
# ruleid: python-insecure-transport
ssl._create_unverified_context()
# ok: python-insecure-transport
requests.get(url, verify=True)
