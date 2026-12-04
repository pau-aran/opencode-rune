"""The JSON envelope every Python driver speaks (`docs/connections-plan.md` §4).

`runner.ts` writes one request to stdin, `{ "op", "connection", "config", "args" }`, and reads the
answer from the last stdout line: `{ "ok": true, "data": ... }` or `{ "ok": false, "error": "..." }`.
While the driver runs, stdout goes to stderr, so a library that prints cannot break the answer.

A driver file ends with `serve(MyDriver)`.
"""

import contextlib
import json
import logging
import os
import sys
from typing import Any, Type

from base import Driver, DriverError, json_value

OPERATIONS = ("test", "inspect", "pull", "push")


def handle(driver_class: Type[Driver], request: Any) -> dict:
    if not isinstance(request, dict) or request.get("op") not in OPERATIONS:
        return {"ok": False, "error": f"Expected {{ op: {' | '.join(OPERATIONS)}, config, args }}"}
    config = request.get("config") if isinstance(request.get("config"), dict) else {}
    args = request.get("args") if isinstance(request.get("args"), dict) else {}
    try:
        driver = driver_class(config, connection=str(request.get("connection") or driver_class.platform), cwd=os.getcwd())
        try:
            return {"ok": True, "data": getattr(driver, request["op"])(args)}
        finally:
            driver.close()
    except DriverError as error:
        return {"ok": False, "error": str(error)}
    except Exception as error:  # A library's error: its type and message, never a traceback with locals.
        logging.getLogger(__name__).debug("driver failed", exc_info=True)
        return {"ok": False, "error": f"{type(error).__name__}: {error}".strip()}


def serve(driver_class: Type[Driver]) -> None:
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING)
    try:
        request = json.loads(sys.stdin.read())
    except ValueError as error:
        answer: dict = {"ok": False, "error": f"Invalid request: {error}"}
    else:
        with contextlib.redirect_stdout(sys.stderr):
            answer = handle(driver_class, request)
    sys.stdout.write(json.dumps(json_value(answer), allow_nan=False) + "\n")
    sys.stdout.flush()
