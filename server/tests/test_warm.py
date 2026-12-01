"""Checks for the warm Whisper client in server/processor.py, against stand-in helpers (no model is loaded).

    python3 server/tests/test_warm.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import processor  # noqa: E402

PY = sys.executable


def helper(body: str) -> list[str]:
    return [PY, "-c", "import sys, json, time\n" + body]


ECHO = helper('print("ready", flush=True)\n'
              'for line in sys.stdin:\n'
              '    print(json.dumps({"text": "heard " + line.strip()}), flush=True)\n')
SILENT = helper('print("ready", flush=True)\n'
                'for line in sys.stdin:\n'
                '    time.sleep(30)\n')
NEVER_READY = helper("time.sleep(30)\n")
CRASH = helper('print("ready", flush=True)\n'
               'sys.stdin.readline()\n'
               'sys.exit(1)\n')
BROKEN = helper('print("ready", flush=True)\n'
                'for line in sys.stdin:\n'
                '    print(json.dumps({"error": "RuntimeError: bad file"}), flush=True)\n')


def fails(warm: processor.WarmWhisper, wav: str) -> bool:
    try:
        warm.transcribe(Path(wav))
    except processor.WarmError:
        return warm.proc is None                    # a failed helper is always cleared, to be started again
    return False


def main() -> None:
    warm = processor.WarmWhisper(ECHO)
    assert warm.transcribe(Path("/x/a.wav")) == "heard /x/a.wav"
    first = warm.proc
    assert warm.transcribe(Path("/x/b.wav")) == "heard /x/b.wav" and warm.proc is first, "one helper serves every clip"
    warm.stop()
    assert warm.proc is None

    slow = processor.WarmWhisper(SILENT)
    slow.ANSWER_S = 0.5
    assert fails(slow, "/x/a.wav"), "a helper that stops answering is killed, not waited on forever"

    late = processor.WarmWhisper(NEVER_READY)
    late.START_S = 0.5
    assert fails(late, "/x/a.wav"), "a helper that never says ready is killed"

    assert fails(processor.WarmWhisper(CRASH), "/x/a.wav"), "a helper that dies mid-clip"
    assert fails(processor.WarmWhisper(BROKEN), "/x/a.wav"), "a helper that cannot read the clip"

    again = processor.WarmWhisper(ECHO)
    again.proc = None
    assert again.transcribe(Path("/x/c.wav")) == "heard /x/c.wav", "started again after a failure"
    again.stop()
    print("warm: all checks passed")


if __name__ == "__main__":
    main()
