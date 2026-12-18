#!/usr/bin/env python3
"""Read a Claude Code hook payload on stdin, print its Bash command on stdout.

`pre-push-check.sh` used to stand in for a missing `jq` with
`grep -oE '"command"[^,]*'`, which stops at the first comma anywhere in the payload
and has no notion of where a JSON string ends. A comma before the git verb
(`npm run lint:fix, format && git add -A && git commit -m 1`) truncated the capture,
the hook never saw `git commit`, and it allowed the commit with the test gate never
run. A real parser is the fix; this file is it, and it is the only extraction path so
that Windows and macOS cannot disagree about an edge case.

Contract with the caller:

    exit 0  stdout is the command. Empty means "valid payload, nothing to gate" --
            the payload parsed, it simply carries no Bash command.
    exit 1  the payload could not be parsed; stderr says why. The caller must BLOCK.
            An unreadable payload is not evidence of a harmless command.
"""
import json
import sys


def extract(raw):
    """Return the Bash tool's command from a hook payload, or "" if it has none.

    `raw` is bytes: json.loads decodes them as UTF-8 itself, which is what the payload
    always is. Reading stdin in text mode instead would decode with whatever the
    machine's locale happens to be -- cp1252 on a stock Windows Python, and cp1252 has
    no byte 0x8d, so `git commit -m "ship <emoji>"` raised UnicodeDecodeError and the
    gate blocked a perfectly good commit forever. Bytes in, bytes out, UTF-8 on both
    platforms.

    Raises ValueError when `raw` is not a JSON object, so that a malformed payload
    is never mistaken for one carrying no command.
    """
    data = json.loads(raw)  # JSONDecodeError and UnicodeDecodeError are both ValueError
    if not isinstance(data, dict):
        raise ValueError(f"payload is a JSON {type(data).__name__}, expected an object")
    tool_input = data.get("tool_input")
    if not isinstance(tool_input, dict):
        return ""
    command = tool_input.get("command")
    return command if isinstance(command, str) else ""


def main():
    try:
        sys.stdout.buffer.write(extract(sys.stdin.buffer.read()).encode("utf-8"))
    except ValueError as exc:
        sys.stderr.write(f"pre-push-check: cannot parse the hook payload: {exc}\n")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
