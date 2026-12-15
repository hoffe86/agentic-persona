"""Validate a Daily Briefing config.json against the bundled schema.

Standard library only. Prints JSON-pointer locations and rule names, never
config values, so the output is safe to paste into a chat or log. Unknown
properties are reported as warnings: they are preserved but unsupported.

Exit codes: 0 valid (warnings allowed), 2 invalid or unreadable, 64 usage.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

SCHEMA_PATH = Path(__file__).with_name("config.schema.json")
_TYPES = {
    "object": dict,
    "array": list,
    "string": str,
    "boolean": bool,
}


def load_schema() -> dict:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def _type_ok(value, expected: str) -> bool:
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    return isinstance(value, _TYPES[expected])


def _walk(value, schema: dict, pointer: str, errors: list, warnings: list) -> None:
    expected = schema.get("type")
    if expected and not _type_ok(value, expected):
        errors.append(f"{pointer or '/'}: expected {expected}")
        return
    if "oneOf" in schema:
        matches = 0
        for branch in schema["oneOf"]:
            branch_errors: list = []
            _walk(value, branch, pointer, branch_errors, [])
            matches += not branch_errors
        if matches != 1:
            errors.append(f"{pointer}: must match exactly one supported shape")
    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{pointer}: not an allowed value")
    if isinstance(value, str):
        if len(value) < schema.get("minLength", 0):
            errors.append(f"{pointer}: must not be empty")
        if "pattern" in schema and not re.search(schema["pattern"], value):
            errors.append(f"{pointer}: does not match the required format")
        if schema.get("format") == "regex":
            try:
                re.compile(value)
            except re.error:
                errors.append(f"{pointer}: not a valid regular expression")
        if schema.get("format") == "uri":
            try:
                url = urlsplit(value)
                if (not value.startswith("https://") or not url.hostname
                        or url.username is not None or url.password is not None
                        or re.search(r"[\s\\]", value)):
                    raise ValueError()
            except ValueError:
                errors.append(f"{pointer}: expected an absolute HTTPS URL without credentials")
    if isinstance(value, int) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{pointer}: below minimum {schema['minimum']}")
    if isinstance(value, list) and "items" in schema:
        for index, item in enumerate(value):
            _walk(item, schema["items"], f"{pointer}/{index}", errors, warnings)
    if isinstance(value, dict):
        properties = schema.get("properties", {})
        for name in schema.get("required", []):
            if name not in value:
                errors.append(f"{pointer}/{name}: required")
        for name, required in schema.get("dependentRequired", {}).items():
            if name in value:
                for key in required:
                    if key not in value:
                        errors.append(f"{pointer}/{key}: required")
        for name, item in value.items():
            child = f"{pointer}/{_escape(name)}"
            if "propertyNames" in schema:
                _walk(name, schema["propertyNames"], child, errors, warnings)
            if name in properties:
                _walk(item, properties[name], child, errors, warnings)
            elif isinstance(schema.get("additionalProperties"), dict):
                _walk(item, schema["additionalProperties"], child, errors, warnings)
            elif schema.get("additionalProperties") is False:
                errors.append(f"{child}: unsupported property")
            elif properties:
                warnings.append(f"{child}: unknown property (preserved, not supported)")


def _escape(name: str) -> str:
    return name.replace("~", "~0").replace("/", "~1")


def validate(config, schema: dict | None = None) -> tuple[list[str], list[str]]:
    """Return (errors, warnings) as value-free messages."""
    errors: list[str] = []
    warnings: list[str] = []
    _walk(config, schema or load_schema(), "", errors, warnings)
    return errors, warnings


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: validate_config.py <path to config.json>", file=sys.stderr)
        return 64
    try:
        config = json.loads(Path(argv[1]).read_text(encoding="utf-8-sig"))
    except OSError:
        print("INVALID: config file cannot be read")
        return 2
    except json.JSONDecodeError as error:
        print(f"INVALID: not valid JSON (line {error.lineno}, column {error.colno})")
        return 2
    errors, warnings = validate(config)
    for message in warnings:
        print(f"WARNING {message}")
    for message in errors:
        print(f"ERROR {message}")
    if errors:
        print(f"INVALID: {len(errors)} error(s), {len(warnings)} warning(s)")
        return 2
    print(f"OK: {len(warnings)} warning(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
