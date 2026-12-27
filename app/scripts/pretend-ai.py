"""An AI service that only pretends, for the app's self-test: it speaks the
OpenAI way on the port given, knows a few names in Moby-Dick and answers
everything else with the same two sentences. No text leaves the machine."""

import json
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PEOPLE = ["Marta Quill", "Tobin", "Ishmael", "Queequeg", "Ahab", "Peter Coffin", "Father Mapple", "Bildad", "Peleg", "Starbuck", "Stubb"]
PLACES = ["Farrow Point", "Nantucket", "New Bedford", "Spouter-Inn"]


class Pretend(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def say(self, value):
        body = json.dumps(value).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.say({"data": [{"id": "pretend-1"}, {"id": "pretend-2"}]})

    def do_POST(self):
        sent = json.loads(self.rfile.read(int(self.headers["content-length"])))
        prompt = sent["messages"][-1]["content"]
        content = "Ishmael tells this himself, and he has gone to sea before [1]. He does so whenever it is a damp, drizzly November in his soul [2]."
        if sent.get("response_format"):
            text = prompt[prompt.rfind("<book>"):]
            met = [name for name in PEOPLE + PLACES if name in text]
            first = re.sub(r"\s+", " ", text[6:]).strip()[:60]
            content = json.dumps({
                "summary": f"{' and '.join(met[:3]) or 'Nobody by name'}: “{first}…”",
                "names": [{"known": "", "name": name, "kind": "place" if name in PLACES else "person", "also": [],
                           "note": f"{name} is met on the way to the whale.", "ties": []} for name in met],
            })
        self.say({"choices": [{"message": {"content": content}, "finish_reason": "stop"}],
                  "usage": {"prompt_tokens": 2000, "completion_tokens": 100, "total_tokens": 2100}})


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Pretend).serve_forever()
