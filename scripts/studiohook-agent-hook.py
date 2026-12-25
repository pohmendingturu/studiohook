#!/usr/bin/env python3
"""Fail-open bridge for supported agent shell hooks.

Configure this script manually in Codex/Claude hook settings. It never edits
agent configuration files and never writes to stdout.
"""
import json
import os
import re
import socket
import sys
from pathlib import Path

MAX_INPUT = 16384
MAX_COMMAND = 8192
SOCKET_TIMEOUT = 0.15


def redact(command):
    changed = False
    command = re.sub(r"(?i)(https?://)[^/@\s:]+:[^/@\s]+@", lambda m: m.group(1) + "[REDACTED]@", command)
    if "[REDACTED]@" in command:
        changed = True
    quoted_or_word = r'("(?:\\.|[^"])*"|\'(?:\\.|[^\'])*\'|[^\s]+)'
    command, count = re.subn(r"(?i)(Authorization:\s*)(?:(?:Bearer|Basic)\s+)?" + quoted_or_word, r"\1[REDACTED]", command)
    changed = changed or count > 0
    command, count = re.subn(r"(?i)(--(?:token|password|passwd|pass|secret|api-key|apikey|auth|bearer)|-p)(?:\s+|=)" + quoted_or_word, r"\1=[REDACTED]", command)
    changed = changed or count > 0
    command, count = re.subn(r"(?i)\b([A-Z0-9_]*(?:TOKEN|PASSWORD|PASSWD|API_KEY|SECRET)[A-Z0-9_]*)=" + quoted_or_word, r"\1=[REDACTED]", command)
    changed = changed or count > 0
    return command[:MAX_COMMAND], changed or count > 0


def normalize(data, agent_hint=""):
    agent = str(data.get("agent", agent_hint)).lower()
    hook = str(data.get("hook_event_name", data.get("event", "")))
    turn = normalize_turn(data, agent, hook)
    if turn is not None:
        return turn
    tool = str(data.get("tool_name", ""))
    tool_input = data.get("tool_input") if isinstance(data.get("tool_input"), dict) else {}
    command = tool_input.get("command", data.get("command", ""))
    if not isinstance(command, str) or len(command) > MAX_COMMAND:
        return None
    if agent == "" and hook in ("BeforeTool", "AfterTool"):
        agent = "gemini"
    elif agent == "" and hook == "PostToolUseFailure":
        agent = "claude"
    elif agent == "":
        agent = "claude"
    if agent == "gemini":
        if tool != "run_shell_command" or hook not in ("BeforeTool", "AfterTool"):
            return None
        phase = "start" if hook == "BeforeTool" else "finish"
    elif agent == "codex":
        if tool != "Bash" or hook not in ("PreToolUse", "PostToolUse"):
            return None
        phase = "start" if hook == "PreToolUse" else "finish"
    elif agent == "claude":
        if tool != "Bash" or hook not in ("PreToolUse", "PostToolUse", "PostToolUseFailure"):
            return None
        phase = "start" if hook == "PreToolUse" else ("error" if hook == "PostToolUseFailure" else "finish")
    else:
        return None
    if not isinstance(command, str) or not command:
        command = "perintah shell"
    command, had_redaction = redact(command)
    cwd = data.get("cwd", os.getcwd())
    if not isinstance(cwd, str) or len(cwd) > 4096:
        cwd = os.getcwd()
    response = data.get("tool_response")
    exit_code = response.get("exit_code") if isinstance(response, dict) else None
    if not isinstance(exit_code, int) or isinstance(exit_code, bool):
        exit_code = None
    if agent == "gemini" and phase == "finish" and isinstance(response, dict) and response.get("error"):
        phase = "error"
    session_id = data.get("session_id", data.get("sessionId", "agent-session"))
    tool_id = data.get("tool_use_id", data.get("toolUseId", data.get("id", "tool-call")))
    return {"version": 1, "agent": agent, "event": phase, "sessionId": str(session_id)[:256], "toolUseId": str(tool_id)[:256], "cwd": cwd, "command": command, "exitCode": exit_code, "durationMs": data.get("duration_ms") if isinstance(data.get("duration_ms"), int) else None, "hadRedaction": had_redaction}


def normalize_turn(data, agent, hook):
    if agent == "":
        agent = "gemini" if hook in ("BeforeAgent", "AfterAgent") else "claude"
    events = {
        "codex": {
            "UserPromptSubmit": "turn_start",
            "Stop": "turn_done",
            "Interrupt": "turn_error",
            "SessionEnd": "session_end",
        },
        "claude": {
            "UserPromptSubmit": "turn_start",
            "Stop": "turn_done",
            "StopFailure": "turn_error",
            "Interrupt": "session_end",
            "SessionEnd": "session_end",
        },
        "gemini": {
            "BeforeAgent": "turn_start",
            "AfterAgent": "turn_done",
            "SessionEnd": "session_end",
        },
    }
    phase = events.get(agent, {}).get(hook)
    if phase is None:
        return None
    session_id = data.get("session_id", data.get("sessionId", "agent-session"))
    turn_id = data.get("turn_id", data.get("turnId"))
    cwd = data.get("cwd", os.getcwd())
    duration = data.get("duration_ms", data.get("durationMs"))
    if not isinstance(session_id, str) or not isinstance(cwd, str):
        return None
    if turn_id is not None and not isinstance(turn_id, str):
        return None
    if duration is not None and (not isinstance(duration, int) or isinstance(duration, bool)):
        duration = None
    # Build a narrow allowlisted payload; prompt, transcript and tool result
    # fields are never copied to the private socket.
    payload = {
        "version": 1,
        "kind": "turn",
        "agent": agent,
        "event": phase,
        "sessionId": session_id[:256],
        "cwd": cwd[:4096],
    }
    if turn_id:
        payload["turnId"] = turn_id[:256]
    if duration is not None and 0 <= duration <= 600000:
        payload["durationMs"] = duration
    return payload


def main():
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(raw) > MAX_INPUT:
            return
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            return
        hint = sys.argv[1].lower() if len(sys.argv) > 1 and sys.argv[1].lower() in ("codex", "claude", "gemini") else ""
        payload = normalize(data, hint)
        runtime = os.environ.get("XDG_RUNTIME_DIR")
        if payload is None:
            return
        # Gemini requires hook stdout to be JSON; {} is a neutral response.
        if hint == "gemini":
            sys.stdout.write("{}")
        if not runtime:
            return
        path = Path(runtime) / "studiohook" / "agent-hooks.sock"
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(SOCKET_TIMEOUT)
            client.connect(str(path))
            client.sendall(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
            client.shutdown(socket.SHUT_WR)
    except BaseException:
        return


if __name__ == "__main__":
    main()
