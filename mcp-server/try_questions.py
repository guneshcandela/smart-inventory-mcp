r"""
Ask the running MCP server a set of tricky questions and print what it answers.

    .\.venv\Scripts\python try_questions.py                 # default question set
    .\.venv\Scripts\python try_questions.py "how many ax-200?" "what is running out?"

Uses POST /api/mcp-query - the same path as the Employee page - so with ANTHROPIC_API_KEY set the answers come
from Claude (each question is a few API calls).
"""

import os
import sys
import time

import httpx
from dotenv import load_dotenv

load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))
URL = f"http://127.0.0.1:{os.getenv('MCP_PORT', '8000')}"
TOKEN = os.getenv("MCP_API_TOKEN", "")

QUESTIONS = [
    "how many ax-200 do we have?",
    "stock of AX200NGW",
    "do we have enough directional antena for 50 more?",
    "whats the value of all attenuators in rupees",
    "which supplier do we buy be200 from and how long does it take?",
    "green chassis vs grey chassis - how many of each?",
    "what is out of stock?",
    "any mistakes in the sheet?",
]


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # Windows consoles default to cp1252
    questions = sys.argv[1:] or QUESTIONS
    health = httpx.get(f"{URL}/health", timeout=10).json()
    print(f"MCP server {URL}: engine={health.get('engine')} model={health.get('model')} effort={health.get('effort')} backend={health.get('backend')}\n")
    for q in questions:
        start = time.perf_counter()
        r = httpx.post(f"{URL}/api/mcp-query", json={"prompt": q}, headers={"Authorization": f"Bearer {TOKEN}"}, timeout=180)
        data = r.json()
        tools = ", ".join(c["tool"] + str(c.get("args") or "") for c in data.get("toolCalls", []))
        print(f"Q: {q}\n   [{data.get('engine')}{' - ' + data['fallbackReason'] if data.get('fallbackReason') else ''}] "
              f"{time.perf_counter() - start:.1f}s  tools: {tools or '-'}")
        print("   " + (data.get("answer") or str(data)).replace("\n", "\n   "))
        for box in data.get("highlights") or []:
            print(f"   [{box['label']}: {box['value']}{' - ' + box['detail'] if box.get('detail') else ''}]")
        for point in data.get("points") or []:
            print(f"   - {point}")
        if data.get("devices"):
            print("   cards: " + ", ".join(d.get("deviceName", "?") for d in data["devices"]))
        print()


if __name__ == "__main__":
    main()
